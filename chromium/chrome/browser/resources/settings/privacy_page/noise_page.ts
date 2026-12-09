// Copyright 2026 The Helium Authors
// You can use, redistribute, and/or modify this source code under
// the terms of the GPL-3.0 license that can be found in the LICENSE file.

import 'chrome://resources/cr_elements/cr_button/cr_button.js';
import 'chrome://resources/cr_elements/cr_input/cr_input.js';
import type {CrInputElement} from 'chrome://resources/cr_elements/cr_input/cr_input.js';
import '/shared/settings/md_select.css.js';
import '../controls/settings_toggle_button.js';
import '../settings_page/settings_subpage.js';
import '../settings_shared.css.js';
import '../site_settings/category_setting_exceptions.js';

import {PolymerElement} from 'chrome://resources/polymer/v3_0/polymer/polymer_bundled.min.js';

import {PrefService} from '/shared/settings/prefs2/pref_service.js';
import {PrefServiceObserverMixin} from '/shared/settings/prefs2/pref_service_observer_mixin.js';

import {SettingsViewMixin} from '../settings_page/settings_view_mixin.js';
import {loadTimeData} from '../i18n_setup.js';
import {ContentSettingsTypes} from '../site_settings/constants.js';

import {getTemplate} from './noise_page.html.js';

const LOC_PREFS = {
  'helium.noise.sensor_location.latitude': 'sensorLatitude_',
  'helium.noise.sensor_location.longitude': 'sensorLongitude_',
  'helium.noise.sensor_location.accuracy': 'sensorAccuracy_',
  'helium.noise.sensor_location.timezone': 'sensorTimezone_',
  'helium.noise.sensor_location.locale': 'sensorLocale_',
  'helium.noise.sensor_location.profiles': 'sensorProfiles_',
  'helium.noise.sensor_location.selected': 'sensorSelected_',
} as const;

interface SensorLocation {
  latitude: number;
  longitude: number;
  accuracy: number;
  timezone?: string;
  locale?: string;
}

const COORDINATES = ['latitude', 'longitude', 'accuracy'] as const;
const REGION_FIELDS = ['timezone', 'locale'] as const;
const LOCATION_FIELDS = [...COORDINATES, ...REGION_FIELDS] as const;
type Coordinate = typeof COORDINATES[number];
type RegionField = typeof REGION_FIELDS[number];
type LocationField = typeof LOCATION_FIELDS[number];
const UNSET = {latitude: -91, longitude: -181, accuracy: -1, timezone: '', locale: ''};

function validField(field: Coordinate, value: number): boolean {
  if (!Number.isFinite(value)) {
    return false;
  }
  switch (field) {
    case 'latitude':
      return value >= -90 && value <= 90;
    case 'longitude':
      return value >= -180 && value <= 180;
    case 'accuracy':
      return value >= 0;
  }
}

function normalizeRegionField(field: RegionField, value: unknown): string|null {
  if (value === '') {
    return '';
  }
  if (typeof value !== 'string' || value.length > 255) {
    return null;
  }
  try {
    if (field === 'timezone') {
      // Intl also accepts numeric UTC offsets; the renderer expects an IANA ID.
      if (!/^[A-Za-z]/.test(value)) {
        return null;
      }
      return Intl.DateTimeFormat('en', {timeZone: value}).resolvedOptions().timeZone;
    }
    return Intl.getCanonicalLocales(value)[0] ?? null;
  } catch {
    return null;
  }
}

function validLocation(location: SensorLocation|undefined): boolean {
  return !!location &&
      COORDINATES.every(field => validField(field, location[field])) &&
      REGION_FIELDS.every(field => location[field] === undefined ||
          normalizeRegionField(field, location[field]) !== null);
}

function locationKey(field: LocationField): string {
  return 'helium.noise.sensor_location.' + field;
}

const PROFILES_PREF = 'helium.noise.sensor_location.profiles';
const SELECTED_PREF = 'helium.noise.sensor_location.selected';

const SettingsNoisePageElementBase =
    PrefServiceObserverMixin(SettingsViewMixin(PolymerElement));

export class SettingsNoisePageElement extends SettingsNoisePageElementBase {
  static get is() {
    return 'settings-noise-page';
  }

  static get template() {
    return getTemplate();
  }

  static get properties() {
    return {
      contentSettingsTypesEnum_: {
        type: Object,
        value: ContentSettingsTypes,
      },

      sensorLatitude_: Object,
      sensorLongitude_: Object,
      sensorAccuracy_: Object,
      sensorTimezone_: Object,
      sensorLocale_: Object,
      sensorProfiles_: Object,
      sensorSelected_: Object,
      profileBusy_: {type: Boolean, value: false},
      profileError_: {type: String, value: ''},
      sensorProfileNames_: {
        type: Array,
        computed: 'computeSensorProfileNames_(sensorProfiles_)',
      },
    };
  }

  declare private sensorProfileNames_: string[];

  declare private profileBusy_: boolean;
  declare private profileError_: string;

  // Mirrored on every connection; the mixin drops observers on disconnect.
  declare private sensorLatitude_: chrome.settingsPrivate.PrefObject<number>|
      undefined;
  declare private sensorLongitude_: chrome.settingsPrivate.PrefObject<number>|
      undefined;
  declare private sensorAccuracy_: chrome.settingsPrivate.PrefObject<number>|
      undefined;
  declare private sensorTimezone_?: chrome.settingsPrivate.PrefObject<string>;
  declare private sensorLocale_?: chrome.settingsPrivate.PrefObject<string>;
  declare private sensorProfiles_: chrome
      .settingsPrivate.PrefObject<{[key: string]: SensorLocation}>|undefined;
  declare private sensorSelected_: chrome.settingsPrivate.PrefObject<string>|
      undefined;

  override connectedCallback() {
    super.connectedCallback();
    this.mirrorPrefs(LOC_PREFS);
  }

  override focusBackButton() {
    this.shadowRoot!.querySelector('settings-subpage')!.focusBackButton();
  }

  private computeSensorProfileNames_(): string[] {
    const profiles = this.sensorProfiles_?.value;
    return profiles ? Object.keys(profiles).sort() : [];
  }

  private unsetSentinelValue_(
      pref: chrome.settingsPrivate.PrefObject<number>|undefined,
      sentinel: number): string {
    const value = pref?.value;
    return value === undefined || value === sentinel ? '' : String(value);
  }

  private isSelectedName_(
      name: string,
      pref: chrome.settingsPrivate.PrefObject<string>|undefined): boolean {
    return pref?.value === name;
  }

  private profileControlsInert_(
      selected: chrome.settingsPrivate.PrefObject<string>|undefined,
      busy: boolean): boolean {
    return !selected || busy;
  }

  private clearProfileError_() {
    this.profileError_ = '';
  }

  // Serialize location edits across Settings tabs. Refresh the keys under
  // the lock: PrefService skips writes that match its renderer-local cache.
  private async editLocation_(
      operation: (prefs: PrefService) => Promise<void>,
      singleField?: LocationField) {
    if (this.profileBusy_) {
      return;
    }
    if (!singleField) {
      this.profileBusy_ = true;
    }
    try {
      await navigator.locks.request('helium-sensor-location', async () => {
        const prefs = PrefService.getInstance();
        const keys = singleField ? [locationKey(singleField)] :
            [SELECTED_PREF, PROFILES_PREF, ...LOCATION_FIELDS.map(locationKey)];
        await Promise.all(keys.map(key => prefs.refreshPrefFromBackend(key)));
        this.clearProfileError_();
        await operation(prefs);
      });
    } catch {
      this.profileError_ = loadTimeData.getString('noiseSensorProfileWriteFailed');
    } finally {
      if (!singleField) {
        this.profileBusy_ = false;
      }
    }
  }

  private async writePref_(prefs: PrefService, key: string, value: unknown) {
    if (!await prefs.setPrefValue(key, value)) {
      throw new Error('Location preference was not saved');
    }
  }

  private onSensorNumberFieldChanged_(event: Event) {
    const input = event.currentTarget as CrInputElement;
    const field = COORDINATES.find(key => key === input.dataset['field']);
    if (!field) {
      return;
    }
    const empty = input.value.trim() === '';
    const value = empty ? UNSET[field] : Number(input.value);
    // cr-input does not forward step; use the same ranges for decimal inputs
    // and stored profiles. In particular, an incomplete number is not zero.
    input.invalid = input.inputElement.validity.badInput ||
        (!empty && !validField(field, value));
    if (!input.invalid) {
      void this.editLocation_(
          prefs => this.writePref_(prefs, locationKey(field), value), field);
    }
  }

  private onSensorRegionFieldChanged_(event: Event) {
    const input = event.currentTarget as CrInputElement;
    const field = REGION_FIELDS.find(key => key === input.dataset['field']);
    if (!field) {
      return;
    }
    const value = normalizeRegionField(field, input.value.trim());
    input.invalid = value === null;
    if (value !== null) {
      input.value = value;
      void this.editLocation_(
          prefs => this.writePref_(prefs, locationKey(field), value), field);
    }
  }

  private readLocation_(): SensorLocation|null {
    const prefs = PrefService.getInstance();
    const number = (field: Coordinate) =>
        prefs.getPref<number>(locationKey(field)).value;
    const location = {
      latitude: number('latitude'), longitude: number('longitude'),
      accuracy: number('accuracy'),
      timezone: prefs.getPref<string>(locationKey('timezone')).value,
      locale: prefs.getPref<string>(locationKey('locale')).value,
    };
    const fields = this.shadowRoot!.querySelectorAll<CrInputElement>('cr-input[data-field]');
    if (!validLocation(location) || Array.from(fields).some(input => input.invalid)) {
      this.profileError_ = loadTimeData.getString('noiseSensorProfileInvalid');
      return null;
    }
    return location;
  }

  private async onSensorProfileSelected_(event: Event) {
    if (this.profileBusy_) {
      return;
    }
    const select = event.currentTarget as HTMLSelectElement;
    const name = select.value;
    await this.editLocation_(async prefs => {
      if (!name) {
        await this.writePref_(prefs, SELECTED_PREF, '');
        return;
      }
      const location =
          prefs.getPref<Record<string, SensorLocation>>(PROFILES_PREF).value[name];
      if (!location || !validLocation(location)) {
        this.profileError_ = loadTimeData.getString('noiseSensorProfileInvalid');
        return;
      }
      // A navigation may read these ordinary prefs between any two writes.
      // Acknowledge "unavailable" first; publish accuracy only after all other
      // values are accepted. A rejected write leaves the partial fix unusable.
      await this.writePref_(prefs, locationKey('accuracy'), UNSET.accuracy);
      await this.writePref_(prefs, SELECTED_PREF, '');
      for (const field of LOCATION_FIELDS) {
        if (field !== 'accuracy') {
          const value = field === 'timezone' || field === 'locale' ?
              normalizeRegionField(field, location[field] ?? '') : location[field];
          await this.writePref_(prefs, locationKey(field), value);
        }
      }
      await this.writePref_(prefs, locationKey('accuracy'), location.accuracy);
      await this.writePref_(prefs, SELECTED_PREF, name);
    });

    select.value = PrefService.getInstance().getPref<string>(SELECTED_PREF).value;
    this.syncLocationInputs_(LOCATION_FIELDS);
  }

  private async onClearRegion_() {
    await this.editLocation_(async prefs => {
      for (const field of REGION_FIELDS) {
        await this.writePref_(prefs, locationKey(field), '');
      }
    });
    this.syncLocationInputs_(REGION_FIELDS);
  }

  // Clear invalid, unsaved edits even if the stored value did not change.
  private syncLocationInputs_(fields: readonly LocationField[]) {
    const prefs = PrefService.getInstance();
    for (const field of fields) {
      const input = this.shadowRoot!.querySelector<CrInputElement>(
          `cr-input[data-field="${field}"]`)!;
      const value = prefs.getPref<number|string>(locationKey(field)).value;
      input.invalid = false;
      input.value = value === UNSET[field] ? '' : String(value);
    }
  }

  private onSensorProfileAdd_() {
    const input = this.shadowRoot!.querySelector<CrInputElement>('#sensorProfileName')!;
    const name = input.value.trim();
    if (!name) {
      input.focus();
      return;
    }
    void this.editLocation_(async prefs => {
      const profiles = prefs.getPref<Record<string, SensorLocation>>(PROFILES_PREF).value;
      if (Object.prototype.hasOwnProperty.call(profiles, name)) {
        this.profileError_ = loadTimeData.getString('noiseSensorProfileDuplicate');
        return;
      }
      const location = this.readLocation_();
      if (location) {
        // A computed property treats "__proto__" as an ordinary profile name.
        await this.writePref_(prefs, PROFILES_PREF, {...profiles, [name]: location});
        await this.writePref_(prefs, SELECTED_PREF, name);
        input.value = '';
      }
    });
  }

  private onSensorProfileUpdate_() {
    const name = this.sensorSelected_?.value;
    if (name) {
      void this.editLocation_(async prefs => {
        const profiles = prefs.getPref<Record<string, SensorLocation>>(PROFILES_PREF).value;
        if (!Object.prototype.hasOwnProperty.call(profiles, name)) {
          return;
        }
        const location = this.readLocation_();
        if (location) {
          await this.writePref_(prefs, PROFILES_PREF, {...profiles, [name]: location});
        }
      });
    }
  }

  private onSensorProfileDelete_() {
    const name = this.sensorSelected_?.value;
    if (name) {
      void this.editLocation_(async prefs => {
        if (!await prefs.deletePrefDictEntry(PROFILES_PREF, name)) {
          throw new Error('Location profile was not removed');
        }
        if (prefs.getPref<string>(SELECTED_PREF).value === name) {
          await this.writePref_(prefs, SELECTED_PREF, '');
        }
      });
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'settings-noise-page': SettingsNoisePageElement;
  }
}

customElements.define(SettingsNoisePageElement.is, SettingsNoisePageElement);
