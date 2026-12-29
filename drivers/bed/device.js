'use strict';

const Homey = require('homey');
const { migrateCapabilities } = require('../../lib/capability-migration');
const { problem, say } = require('../../lib/messages');
const { resolveProxyConfig } = require('../../lib/proxy-config');

// Homey has no "press and hold" event: a button gives a single press, with no
// signal that the user let go. So the buttons run until stop is pressed,
// instead of for a fixed duration.
const MOTOR_CAPABILITIES = Object.freeze({
  linak_bed_leg_up: 'legUp',
  linak_bed_leg_down: 'legDown',
  linak_bed_back_up: 'backUp',
  linak_bed_back_down: 'backDown',
  linak_bed_both_up: 'bothUp',
  linak_bed_both_down: 'bothDown',
  linak_bed_sit_up: 'sitUp',
  linak_bed_leg_relief: 'legRelief',
});

// A label that starts a log line reads better with a capital.
const sentence = (text) => String(text).charAt(0).toUpperCase() + String(text).slice(1);

// Why the movement ended, as the proxy names it. The texts are in
// lib/messages.js. 'replaced' is not listed: a newer press took over then, and
// the bed is still moving.
const STOP_REASONS = new Set(['stopped', 'timeout', 'removed']);
const stopReason = (stoppedBy) => (STOP_REASONS.has(stoppedBy) ? stoppedBy : 'finished');

// The buttons run until the user presses stop. The limit is a safety net, not
// a normal run time: it only kicks in if the stop never arrives.
const DEFAULT_MAX_RUN_SECONDS = 45;

// How long "flat" drives downwards. Long enough to reach the end stop from the
// highest position; once there the motors stop by themselves, so overshooting
// costs nothing but the time.
const DEFAULT_FLAT_SECONDS = 30;

// Signal strength had no source in normal operation: RSSI follows the
// advertisement, and an ordinary command skips the advertisement wait because
// the address type is stored from pairing. So the tile showed the same number
// for days.
//
// A short scan at regular intervals fills it, and also tells whether the bed
// answers at all. Scanning does NOT lock out the bed's remote (only a BLE
// connection does that), so this costs nothing beyond a few seconds of
// advertisements.
const DEFAULT_SIGNAL_INTERVAL_MINUTES = 6 * 60;
// 12 seconds, not 8. Pairing uses 12, and that is the length proven to find
// both beds here: the weaker one is at -87 dBm and did not manage to
// advertise within 8 seconds.
const SIGNAL_SCAN_MS = 12000;
const SIGNAL_FIRST_DELAY_MS = 90 * 1000;

// The settings of the bed that are really the app's; see onSettings.
const PROXY_SETTINGS = Object.freeze(['proxyHost', 'proxyPort', 'proxyKey']);

// The order here is the order the device should end up with in the app.
const REQUIRED_CAPABILITIES = Object.freeze([
  'linak_bed_back_up',
  'linak_bed_back_down',
  'linak_bed_leg_up',
  'linak_bed_leg_down',
  'linak_bed_light',
  'linak_bed_stop',
  'linak_bed_sit_up',
  'linak_bed_leg_relief',
  'linak_bed_both_up',
  'linak_bed_both_down',
  'linak_bed_connection',
  // The last two are in this order because the migration removes first and
  // adds afterwards: a device that had measure_signal_strength ends up exactly
  // like this by itself, without the order having to be rebuilt.
  //
  // measure_signal_strength is Homey's built-in capability, and it draws a
  // WiFi icon that cannot be overridden. This is the Bluetooth signal between
  // the ESP32 and the bed, so it got its own capability with the right icon.
  'linak_bed_signal_refresh',
  'linak_bed_signal',
  // The ESP32's own WiFi signal. Here Homey's built-in capability is the right
  // one: this IS WiFi, and the WiFi icon belongs on it.
  'measure_signal_strength',
]);

class BedDevice extends Homey.Device {
  async onInit() {
    this._mac = this.getStoreValue('mac') || this.getData().id;
    this._addressType = this.getStoreValue('addressType');
    if (this._addressType === undefined) this._addressType = null;

    // GATT handles stored after the first service discovery, saving ~1 s per
    // connection. Discarded in _onCommandError if they turn out to be wrong.
    this._storedHandles = this.getStoreValue('gattHandles') || null;

    await migrateCapabilities(this, REQUIRED_CAPABILITIES);

    for (const capability of Object.keys(MOTOR_CAPABILITIES)) {
      this.registerCapabilityListener(capability, () => this._onMotorButton(capability));
    }

    this.registerCapabilityListener('linak_bed_stop', () => this.stopMovement());
    this.registerCapabilityListener('linak_bed_light', () => this.setLight(!this.lightIsOn()));
    this.registerCapabilityListener('linak_bed_signal_refresh', () => this.refreshStatus());

    await this._setConnection('idle');
    this._startSignalRefresh();
    this.showProxySettings();
    this.log(`LINAK bed ready: ${this._mac}`);
  }

  // A setting that was never saved is undefined on devices paired before it
  // existed. The default is on for both.
  _bluetoothAutoEnabled() {
    return this.getSetting('signalAutoRefresh') !== false;
  }

  _wifiAutoEnabled() {
    return this.getSetting('wifiAutoRefresh') !== false;
  }

  _readyAutoEnabled() {
    return this.getSetting('readyAutoRefresh') !== false;
  }

  _signalAutoEnabled() {
    return this._bluetoothAutoEnabled() || this._wifiAutoEnabled() || this._readyAutoEnabled();
  }

  _signalIntervalMs() {
    const minutes = Number(this.getSetting('signalIntervalMinutes'));
    // Lower limit 5 min: each scan takes 12 s, and the button covers the need
    // for an immediate answer.
    const safe = Number.isFinite(minutes) && minutes >= 5
      ? minutes : DEFAULT_SIGNAL_INTERVAL_MINUTES;
    return safe * 60 * 1000;
  }

  // The first measurement comes a little while after startup, not in the middle
  // of it: Homey has enough to do then. The beds are spread apart by their MAC,
  // so two beds do not scan in the same second at every startup.
  _startSignalRefresh() {
    this._stopSignalRefresh();
    if (!this._signalAutoEnabled()) return;
    const spreadMs = ((parseInt(this._mac.slice(-2), 16) || 0) % 60) * 1000;
    this._signalFirstTimer = this.homey.setTimeout(() => {
      this._refreshSignal();
      this._signalTimer = this.homey.setInterval(() => this._refreshSignal(), this._signalIntervalMs());
    }, SIGNAL_FIRST_DELAY_MS + spreadMs);
  }

  _stopSignalRefresh() {
    if (this._signalFirstTimer) this.homey.clearTimeout(this._signalFirstTimer);
    if (this._signalTimer) this.homey.clearInterval(this._signalTimer);
    this._signalFirstTimer = null;
    this._signalTimer = null;
  }

  // The button. Homey times out a capability listener that takes too long, and
  // the measurement takes 12 seconds: the user got "timeout" even though the
  // measurement went fine. Same trick as the movement buttons: acknowledge at
  // once, and let the job continue in the background.
  //
  // The error does not disappear: the ready status is set to "Error" when the
  // bed does not answer, and that is the tile the user looks at anyway.
  async refreshStatus() {
    this.measureStatus().catch((error) => this.error('Status measurement failed', error.message));
    return true;
  }

  // Everything that can be measured, in one go. The scan is shared by the
  // Bluetooth number and the ready status: scanning twice for the same thing
  // would be 24 seconds to no purpose.
  async measureStatus() {
    // A moving bed is not scanned, and that is not the same as a silent bed.
    if (this.isMoving()) {
      this.log('Status measurement skipped: the bed is moving');
      return true;
    }

    const entry = await this._scanForBed();
    if (entry) await this._reportSignal(entry.rssi);
    else this._trigger('linak_bed_no_answer', {});
    await this._applyReadyState(Boolean(entry));

    const wifi = await this._measureWifiOnce().catch(() => null);

    if (!entry && wifi === null) {
      throw problem('nothingAnswered');
    }

    this.log(`Status measurement done: bed ${entry ? `${entry.rssi} dBm` : 'did not answer'}, `
      + `WiFi ${wifi === null ? 'unknown' : `${wifi} dBm`}`);
    return true;
  }

  // Ready status: the bed answered the scan, or it did not. A movement in
  // progress owns the state field and must not be overwritten.
  async _applyReadyState(seen) {
    const state = this.getCapabilityValue('linak_bed_connection');
    if (state === 'moving' || state === 'busy') return;
    await this._setConnection(seen ? 'idle' : 'error');
  }

  // Background work: nothing here should reach the user or bring down the app.
  // If the proxy address is not set, _proxy() throws, and that is the right
  // answer here too, just silently.
  async _refreshSignal() {
    // Do not steal the socket from a movement in progress.
    if (!this.isMoving() && (this._bluetoothAutoEnabled() || this._readyAutoEnabled())) {
      try {
        const entry = await this._scanForBed();
        if (entry && this._bluetoothAutoEnabled()) {
          await this._reportSignal(entry.rssi);
          this.log(`Signal strength updated: ${entry.rssi} dBm`);
        }
        if (!entry) {
          this.log(`The bed did not advertise within ${SIGNAL_SCAN_MS} ms`);
          this._trigger('linak_bed_no_answer', {});
        }
        if (this._readyAutoEnabled()) await this._applyReadyState(Boolean(entry));
      } catch (error) {
        this.log('Status measurement skipped', error.message);
      }
    }

    if (this._wifiAutoEnabled()) {
      try {
        await this._measureWifiOnce();
      } catch (error) {
        this.log('WiFi measurement skipped', error.message);
      }
    }
  }

  // The WiFi signal is read from the proxy, not from the bed. The value is the
  // same on both beds (there is one ESP32), and that is correct: that is the
  // link they share.
  async _measureWifiOnce() {
    if (!this.hasCapability('measure_signal_strength')) return null;

    const dbm = await this._proxy().wifiSignal();
    if (!Number.isFinite(dbm)) return null;

    const rounded = Math.round(dbm);
    await this.setCapabilityValue('measure_signal_strength', rounded).catch(() => {});
    this.log(`WiFi signal updated: ${rounded} dBm`);
    return rounded;
  }

  // Returns the advertisement, or null when the bed did not answer. No
  // advertisement means out of range or silent: then it is more correct to
  // leave the previous number than to invent a new one. The callers check that
  // the bed is not moving: null must only ever mean silent.
  async _scanForBed() {
    const seen = await this._proxy().discover({ durationMs: SIGNAL_SCAN_MS });
    return seen.find((entry) =>
      String(entry.mac).toUpperCase() === String(this._mac).toUpperCase()) || null;
  }

  // When the user turns the automation on or off, it must work without a restart.
  async onSettings({ newSettings, changedKeys }) {
    // The address belongs to the app, since the beds share one board: the app checks
    // it, saves it and shows it on the other beds. An error here ends up on the screen.
    if (changedKeys.some((key) => PROXY_SETTINGS.includes(key))) {
      await this.homey.app.saveProxy({
        host: newSettings.proxyHost,
        port: newSettings.proxyPort,
        key: newSettings.proxyKey,
      });
    }

    const signalKeys = [
      'signalAutoRefresh', 'wifiAutoRefresh', 'readyAutoRefresh', 'signalIntervalMinutes',
    ];
    if (changedKeys.some((key) => signalKeys.includes(key))) {
      // The setting is not written yet when this is called, so the timer is set
      // up on the next tick.
      this.homey.setTimeout(() => this._startSignalRefresh(), 100);
    }
  }

  // Copies the app's address into the settings of this bed, wherever it was changed.
  async showProxySettings() {
    const { host, port, key } = resolveProxyConfig(this.homey.settings);
    const current = { proxyHost: host || '', proxyPort: port, proxyKey: key || '' };
    if (PROXY_SETTINGS.every((name) => this.getSetting(name) === current[name])) return;
    await this.setSettings(current)
      .catch((error) => this.error('Could not show the proxy address', error.message));
  }

  // onDeleted is the event Homey emits when the USER deletes the device. Without
  // it a movement in progress keeps running in the proxy, which knows nothing
  // about Homey devices and would only stop at the safety limit.
  async onDeleted() {
    this._newRun();
    this._stopSignalRefresh();
    this.homey.app.forgetBed(this._mac);
    this.log(`Bed deleted: ${this._mac} released`);
    // The group counts the beds again without this one.
    this._notifyGroups();
    this._notifyLightsGone();
  }

  // homey.setInterval is cleared automatically when the instance is torn down,
  // but a deleted bed should stop scanning at once, not when the app stops.
  async onUninit() {
    this._stopSignalRefresh();
  }

  // --- Repair ---------------------------------------------------------------

  // What the user means by "restart the app": release the BLE session for this
  // bed and tear down the proxy client, so the next command builds everything
  // fresh. An app cannot restart itself through the SDK, but this is the part
  // that a restart actually fixes.
  async resetConnection() {
    this.homey.app.forgetBed(this._mac);
    this.homey.app.resetProxy();
    await this._setConnection('idle');
    this.log('Connection reset from the repair view');
    return true;
  }

  // Stored GATT handles save ~1 s per connection, but become wrong if the bed
  // has received new firmware. ATT error 1 clears them on its own; this is the
  // way out when the bed answers with something else instead.
  async forgetStoredHandles() {
    this._storedHandles = null;
    await this.unsetStoreValue('gattHandles').catch(() => {});
    this.log('Stored GATT handles cleared from the repair view');
    return true;
  }

  // Last resort when the bed refuses to connect: ask the proxy to forget the
  // bond with this particular bed. The stored handles belong to the session
  // that is now gone, so they are thrown away at the same time.
  async forgetBond() {
    try {
      await this._proxy().forgetBond(this._mac);
    } catch (error) {
      this.error('Could not forget the bond', error.message);
      throw this.homey.app.userError(error);
    }
    await this.forgetStoredHandles();
    this.log('Forgot the bond with the bed: the next connection bonds again');
    return true;
  }

  _proxy() {
    return this.homey.app.getProxy();
  }

  // Fire and forget, like the notifications to the group and the light device:
  // an error in a Flow card must never bring down the command on its way to
  // the bed.
  _trigger(id, tokens, state = undefined) {
    try {
      this.homey.flow.getDeviceTriggerCard(id).trigger(this, tokens, state)
        .catch((error) => this.error(`Trigger ${id} failed`, error.message));
    } catch (error) {
      this.error(`Trigger ${id} does not exist`, error.message);
    }
  }

  async _setConnection(state) {
    if (!this.hasCapability('linak_bed_connection')) return;
    await this.setCapabilityValue('linak_bed_connection', state).catch(() => {});
    this._notifyGroups();
  }

  // "Both beds" shows the sum of the beds, so it has to be told when this one
  // changes. Fire and forget: the group is cosmetic, and an error here must not
  // bring down a command on its way to the bed.
  _notifyGroups() {
    try {
      for (const group of this.homey.drivers.getDriver('all_beds').getDevices()) {
        if (typeof group.refreshConnection === 'function') {
          Promise.resolve(group.refreshConnection()).catch(() => {});
        }
      }
    } catch (error) {
      // The group does not necessarily exist: it is an optional device.
    }
  }

  // The light device is optional, but if it exists, its switch must show the
  // same as the bed. If the light is set from the bed's own button, a Flow card
  // or the group, the light device is told here. Without this the switch would
  // be lying, and then Google Home lies just as much.
  _notifyLights(on) {
    this._eachLight((light) => light.syncFromBed(on));
  }

  // The bed is deleted: the light device has nothing left to control.
  _notifyLightsGone() {
    this._eachLight((light) => light.bedGone());
  }

  // Fire and forget, like the group notification: an error here must not bring
  // down the command on its way to the bed.
  _eachLight(action) {
    try {
      for (const light of this.homey.drivers.getDriver('bed_light').getDevices()) {
        // The group light has no MAC and must hear about every bed: it reads
        // the state of all of them and is on only when each one is on.
        if (!light.getStoreValue('group')) {
          const mac = String(light.getStoreValue('mac') || '').toUpperCase();
          if (mac !== String(this._mac).toUpperCase()) continue;
        }
        Promise.resolve(action(light)).catch(() => {});
      }
    } catch (error) {
      // The light device is an optional device, just like the group.
    }
  }

  async _reportSignal(rssi) {
    if (!Number.isFinite(rssi)) return;
    if (!this.hasCapability('linak_bed_signal')) return;

    // The previous value before it is overwritten: the threshold card must fire
    // on the CROSSING itself, not on every measurement below the level. Which
    // level that is, only the individual flow knows, so the comparison is done
    // in app.js with the state we send along here.
    const previous = this.getCapabilityValue('linak_bed_signal');
    await this.setCapabilityValue('linak_bed_signal', rssi).catch(() => {});

    // The time is stored, not just the value: the app settings show the "last
    // signal", and a number without an age says nothing about whether the bed
    // still answers. Store and not a field in memory, since a restart would
    // otherwise wipe it.
    await this.setStoreValue('signalAt', Date.now()).catch(() => {});

    this._trigger('linak_bed_signal_below', { signal: rssi }, {
      signal: rssi,
      previous: Number.isFinite(previous) ? previous : null,
    });
  }

  // Used by the threshold condition. The last measured value, not a fresh
  // measurement: that takes twelve seconds, and a condition must answer at once.
  signalBelow(level) {
    const value = this.getCapabilityValue('linak_bed_signal');
    if (!Number.isFinite(value)) return false;
    return value < Number(level);
  }

  // setAvailable() is an IPC round trip to the Homey core: unnecessary when the
  // device is already available, which is almost always.
  async _markAvailable() {
    if (this.getAvailable()) return;
    await this.setAvailable().catch(() => {});
  }

  maxRunSeconds() {
    const configured = Number(this.getSetting('maxRunSeconds'));
    if (Number.isFinite(configured) && configured > 0) return configured;
    return DEFAULT_MAX_RUN_SECONDS;
  }

  // How long the BLE session lingers open after the last command. 0 = disconnect
  // at once (the remote is locked out as long as the session is open).
  _lingerMs() {
    const configured = Number(this.getSetting('lingerSeconds'));
    if (Number.isFinite(configured) && configured >= 0) return configured * 1000;
    return 20000;
  }

  _commandOptions(extra = {}) {
    return {
      addressType: this._addressType,
      storedHandles: this._storedHandles,
      lingerMs: this._lingerMs(),
      ...extra,
    };
  }

  // The address type from pairing is a guess when the advertisement did not
  // state it. If the proxy found that the opposite one works, it should be
  // stored, or every single connection costs a failed attempt first.
  async _rememberAddressType(result) {
    const used = result && result.addressType;
    if (used === undefined || used === null || used === this._addressType) return;
    this._addressType = used;
    await this.setStoreValue('addressType', used).catch(() => {});
    this.log(`Address type corrected to ${used}`);
  }

  async _rememberHandles(result) {
    if (this._storedHandles || !result || !result.handles) return;
    this._storedHandles = result.handles;
    await this.setStoreValue('gattHandles', result.handles).catch(() => {});
    this.log('GATT handles stored', result.handles);
  }

  // ATT error 1 (Invalid Handle) means the stored handles are no longer right,
  // typically after a firmware update on the bed. Discard them, so the next
  // command does a full service discovery instead of failing forever.
  _onCommandError(error) {
    if (error && error.attError === 1 && this._storedHandles) {
      this._storedHandles = null;
      this.unsetStoreValue('gattHandles').catch(() => {});
      this.log('Stored GATT handles discarded: the next command does a full discovery');
    }
  }

  async _onMotorButton(capability) {
    return this.pressMotor(MOTOR_CAPABILITIES[capability]);
  }

  // Button press: resolves when the movement has STARTED, not when it is done.
  // A movement can last 45 seconds, and a listener that hangs that long makes
  // the button spin and the whole app feel queued up. The run continues in the
  // background; new presses replace it through the ticket logic in the proxy,
  // and errors after the start are logged by runMotor as before.
  pressMotor(command) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (fn, value) => { if (!settled) { settled = true; fn(value); } };
      this.runMotor(command, this.maxRunSeconds(), { onStarted: () => settle(resolve, true) })
        .then(() => settle(resolve, true))
        .catch((error) => settle(reject, error));
    });
  }

  // Every press, Flow card and stop gets a number. A position is several
  // movements in a row, and it must give up as soon as anything newer has
  // happened: otherwise it carries on with the next step after a stop.
  _newRun() {
    this._run = (this._run || 0) + 1;
    return this._run;
  }

  // Common path for both buttons and Flow cards. Waits until the movement is
  // completely done: the Flow cards must block until "run for X seconds" has
  // actually happened.
  async runMotor(command, durationSeconds, options = {}) {
    this._newRun();
    await this._drive(command, durationSeconds, options);
    return true;
  }

  // One movement. Returns why it ended, as the proxy names it. `announce` is off
  // when runFor is in charge: the triggers must then fire once for the whole
  // run, not once per slice.
  async _drive(command, durationSeconds, { announce = true, ...extraOptions } = {}) {
    // The safety limit applies to ALL ways in, Flow cards too: it used to apply
    // only to the buttons, so a Flow could run longer than the limit the user
    // had set. NaN (a missing Flow argument) also falls safely into this.
    const limit = this.maxRunSeconds();
    const seconds = Number.isFinite(Number(durationSeconds))
      ? Math.min(Number(durationSeconds), limit)
      : limit;

    await this._setConnection('moving');
    const section = this.homey.app.say(command) || command;
    // If we never reported a start, we must not report a stop either. A command
    // that fails during the connection has not moved anything at all.
    let started = false;

    try {
      const result = await this._proxy().sendCommand(this._mac, command,
        this._commandOptions({
          durationSeconds: seconds,
          ...extraOptions,
          // The trigger waits until the bed is ACTUALLY moving, not until we
          // decide to send. Connecting and bonding take time, and can fail.
          onStarted: () => {
            started = true;
            if (announce) this._trigger('linak_bed_started_moving', { section });
            if (typeof extraOptions.onStarted === 'function') extraOptions.onStarted();
          },
        }));

      if (result.stoppedBy === 'replaced') {
        // A newer press took over. That press owns the state now: setting
        // 'idle' here would overwrite its 'moving' while the bed is moving.
        this.log(`${sentence(say(command, 'en') || command)}: replaced by a newer press`);
        return 'replaced';
      }

      this.log(`${sentence(say(command, 'en') || command)}: ${result.repeats} writes,`
        + ` stopped because ${say(stopReason(result.stoppedBy), 'en')},`
        + ` RSSI ${result.rssi} dBm`);
      if (announce) {
        this._trigger('linak_bed_stopped_moving', {
          section,
          reason: this.homey.app.say(stopReason(result.stoppedBy)),
        });
      }
      await this._rememberHandles(result);
      await this._rememberAddressType(result);
      await this._reportSignal(result.rssi);
      await this._markAvailable();
      await this._setConnection('idle');
      return stopReason(result.stoppedBy);
    } catch (error) {
      this._onCommandError(error);
      await this._setConnection('error');
      this.error(`${command} failed`, error.message);
      if (started && announce) {
        this._trigger('linak_bed_stopped_moving', { section, reason: this.homey.app.say('failed') });
      }
      // A separate trigger, and deliberately not the same one: a command that
      // failed DURING the connection never moved anything, and so reports no
      // stop at all. That is exactly the one worth an alert.
      const shown = this.homey.app.userError(error);
      this._trigger('linak_bed_command_failed', { command: section, reason: shown.message });
      // The error is rethrown so that the Flow card shows it to the user.
      throw shown;
    }
  }

  flatSeconds() {
    const configured = Number(this.getSetting('flatSeconds'));
    if (Number.isFinite(configured) && configured > 0) return configured;
    return DEFAULT_FLAT_SECONDS;
  }

  // Runs one motor for `seconds` in total, split into slices that each stay
  // within the safety limit the user has set. The limit is a guard against a
  // command that never gets a stop, as the setting itself says, not a cap on
  // how far the bed can be asked to go, and a position has a known duration.
  //
  // The slices are an implementation detail, so the triggers fire once for the
  // whole run.
  //
  // `run` is the number from _newRun() this movement belongs to. Returns true
  // when the whole time was driven, and false when something newer ended it.
  async runFor(command, seconds, run = this._newRun()) {
    const total = Math.max(0, Math.min(Number(seconds) || 0, 120));
    if (!total) return this._run === run;

    const limit = this.maxRunSeconds();
    const section = this.homey.app.say(command) || command;
    let announced = false;
    let done = 0;
    let ended = 'timeout';

    try {
      while (done < total && ended === 'timeout' && this._run === run) {
        const slice = Math.min(limit, total - done);
        ended = await this._drive(command, slice, {
          announce: false,
          onStarted: announced ? undefined : () => {
            announced = true;
            this._trigger('linak_bed_started_moving', { section });
          },
        });
        done += slice;
      }
    } catch (error) {
      if (announced) {
        this._trigger('linak_bed_stopped_moving', { section, reason: this.homey.app.say('failed') });
      }
      throw error;
    }

    const complete = done >= total && ended === 'timeout' && this._run === run;
    // Replaced by a newer press: the bed is still moving, and that press reports.
    if (ended === 'replaced') return false;
    if (announced) {
      const reason = complete ? 'reached' : (ended === 'timeout' ? 'stopped' : ended);
      this._trigger('linak_bed_stopped_moving', { section, reason: this.homey.app.say(reason) });
    }
    return complete;
  }

  // Flat is the ONLY position the bed can hit exactly without reporting where
  // it is: both motors run to the end stop. So it is the anchor everything else
  // is measured from.
  async goFlat() {
    await this.runFor('bothDown', this.flatSeconds());
    return true;
  }

  // A position is flat plus two known run times. Without the starting point the
  // same numbers would give a different position every time.
  async goToPosition({ back = 0, leg = 0 } = {}) {
    const run = this._newRun();
    const complete = await this.runFor('bothDown', this.flatSeconds(), run)
      && await this.runFor('backUp', back, run)
      && await this.runFor('legUp', leg, run);
    this.log(complete
      ? `Position reached: back ${back} s, legs ${leg} s`
      : 'Position abandoned: stopped, or replaced by a newer press');
    return true;
  }

  // Used by the Flow conditions. The state is the same one the tile shows.
  isMoving() {
    return this.getCapabilityValue('linak_bed_connection') === 'moving';
  }

  isInError() {
    return this.getCapabilityValue('linak_bed_connection') === 'error';
  }

  // Used by the Flow condition. Mirrors the last commanded state.
  lightIsOn() {
    return Boolean(this.getStoreValue('lightOn'));
  }

  async stopMovement() {
    // First, before anything can fail: no later step may start after this.
    this._newRun();
    try {
      await this._proxy().stop(this._mac, { lingerMs: this._lingerMs() });
      await this._setConnection('idle');
      return true;
    } catch (error) {
      this.error('Stop failed', error.message);
      throw this.homey.app.userError(error);
    }
  }

  async setLight(on) {
    // During a movement in progress the light goes through the side channel in
    // the proxy, and the movement owns the state field: do not overwrite
    // 'moving' with 'busy'.
    const moving = this.getCapabilityValue('linak_bed_connection') === 'moving';
    if (!moving) await this._setConnection('busy');
    try {
      const result = await this._proxy().sendCommand(this._mac, on ? 'lightOn' : 'lightOff',
        this._commandOptions());
      await this._rememberHandles(result);
      await this._rememberAddressType(result);
      await this._reportSignal(result.rssi);
      // The bed does not report the light status, and the button is not
      // readable: the state is kept in the store for the Flow condition "the
      // light is on".
      await this.setStoreValue('lightOn', on).catch(() => {});
      this._notifyLights(on);
      await this._markAvailable();
      if (!moving) await this._setConnection('idle');
      // Each movement logs its own line. Without this the light was the only
      // thing you could press without the log showing anything at all.
      this.log(`Light turned ${on ? 'on' : 'off'}, RSSI ${result.rssi} dBm`);
      return true;
    } catch (error) {
      this._onCommandError(error);
      if (!moving) await this._setConnection('error');
      this.error('Light command failed', error.message);
      const shown = this.homey.app.userError(error);
      this._trigger('linak_bed_command_failed', {
        command: this.homey.app.say(on ? 'lightOn' : 'lightOff'),
        reason: shown.message,
      });
      throw shown;
    }
  }
}

module.exports = BedDevice;
