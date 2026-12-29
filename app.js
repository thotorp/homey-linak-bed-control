'use strict';

const Homey = require('homey');
const { BedProxy } = require('./lib/bed-proxy');
const { crossedBelow } = require('./lib/signal-threshold');
const { FirmwareUpdater } = require('./lib/firmware-update');
const { noticeFor } = require('./lib/firmware-notices');
const { EsphomeApiClient } = require('./lib/esphome-api');
const {
  resolveProxyConfig, isValidHost, isValidKey, isValidPort, cleanKey,
  SETTING_HOST, SETTING_PORT, SETTING_KEY, DEFAULT_PORT,
} = require('./lib/proxy-config');
const {
  describe, localize, problem, say,
} = require('./lib/messages');

// Automatic firmware update: { on, hour, failed }. A key of its own, not part of
// the proxy setup, so changing the address leaves the user's choice alone.
const SETTING_AUTO = 'firmwareAuto';

class LinakBedApp extends Homey.App {
  async onInit() {
    this._proxy = null;
    this._firmware = null;
    this.registerFlowCards();
    this._startFirmwareClock();

    // If the user changes the proxy address, the old client is torn down so that the
    // next call builds a new one against the right host.
    this.homey.settings.on('set', (key) => {
      if (![SETTING_HOST, SETTING_PORT, SETTING_KEY].includes(key)) return;
      this.resetProxy();
      this._shareProxySettings();
    });

    const { host, port, source } = resolveProxyConfig(this.homey.settings);
    this.log(`LINAK Bed v${this.manifest.version} initialized — proxy ${host || '(not set)'}:${port} (${source})`);
  }

  // All BLE goes through the ESPHome proxy, not Homey's own radio. The Homey Pro
  // is too far from the bedroom for its own BLE to be usable against the beds.
  getProxy() {
    if (!this._proxy) {
      const { host, port, key } = resolveProxyConfig(this.homey.settings);
      // Fresh install with no saved address. Without this message the user would get
      // "EsphomeApiClient requires a host" out of a Flow card.
      if (!host) {
        throw problem('noProxy');
      }
      this._proxy = new BedProxy({
        host,
        port,
        encryptionKey: key,
        log: (...args) => this.log('[proxy]', ...args),
      });
      this._proxy.on('error', (error) => this.error('Proxy error', error));
      this.log(`ESPHome BLE proxy client created for ${host}:${port}`
        + `${key ? ' (encrypted)' : ''}`);
    }
    return this._proxy;
  }

  // Connects, fetches device info and disconnects again, no BLE involved. It lives
  // here and not in api.js because both the settings page and pairing use it; a
  // bed being paired must not be able to accept a proxy the settings reject.
  async testProxyConnection(host, port, encryptionKey) {
    try {
      return await this._testProxyConnection(host, port, encryptionKey);
    } catch (error) {
      this.error('Proxy test failed', error.message);
      throw this.userError(error);
    }
  }

  async _testProxyConnection(host, port = DEFAULT_PORT, encryptionKey = '') {
    if (!isValidHost(host)) throw problem('badAddress');
    if (!isValidPort(port)) throw problem('badPort');
    if (!isValidKey(encryptionKey)) throw problem('badKey');

    const client = new EsphomeApiClient({
      host: host.trim(),
      port,
      encryptionKey: cleanKey(encryptionKey) || null,
      clientInfo: 'homey-linak-bed-test',
      log: (...args) => this.log('[test]', ...args),
    });

    // An 'error' without a listener throws and takes down the whole app, and a test
    // against a proxy that is down is exactly where socket errors happen. The error
    // is reported anyway through the connect() rejection below.
    client.on('error', () => {});

    try {
      await client.connect({ timeoutMs: 8000 });
      const info = await client.deviceInfo();
      return {
        name: info.friendlyName || info.name,
        esphomeVersion: info.esphomeVersion,
        model: info.model,
        macAddress: info.macAddress,
        // Without bluetooth_proxy in the configuration the node is useless to us, and
        // the error would otherwise not show up until pairing.
        bluetoothProxy: info.bluetoothProxyFeatureFlags > 0,
      };
    } finally {
      await client.close().catch(() => {});
    }
  }

  // Pairing, Repair and the settings of a bed all save here. The address is app-wide:
  // the beds share one board.
  async saveProxy({ host, port, key } = {}) {
    const address = String(host || '').trim();
    const number = Number(port);
    const secret = cleanKey(key);
    if (!isValidHost(address)) throw this.userError(problem('badAddress'));
    if (!isValidPort(number)) throw this.userError(problem('badPort'));
    if (!isValidKey(secret)) throw this.userError(problem('badKey'));
    // Writing these throws away the cached client, so the next call goes to the
    // address that was just set.
    await this.homey.settings.set(SETTING_HOST, address);
    await this.homey.settings.set(SETTING_PORT, number);
    await this.homey.settings.set(SETTING_KEY, secret);
    this.log('Proxy address saved', { host: address, port: number });
    return true;
  }

  // Every bed shows the address in its own settings. Three settings are written in a
  // row, and Homey refuses setSettings on a bed whose onSettings is still running, so
  // this waits a moment and then runs once.
  _shareProxySettings() {
    if (this._shareTimer) this.homey.clearTimeout(this._shareTimer);
    this._shareTimer = this.homey.setTimeout(() => {
      this._shareTimer = null;
      let beds = [];
      try {
        beds = this.homey.drivers.getDriver('bed').getDevices();
      } catch (error) {
        return;
      }
      for (const bed of beds) bed.showProxySettings();
    }, 1000);
  }

  /** The error in the language of the Homey. Log the original first: the log is English. */
  userError(error) {
    return localize(error, this.homey.i18n.getLanguage());
  }

  /** What went wrong in the language of the Homey, or null when it is not a known error. */
  describe(error) {
    return describe(error, this.homey.i18n.getLanguage());
  }

  /** A text from lib/messages.js in the language of the Homey. */
  say(key) {
    return say(key, this.homey.i18n.getLanguage());
  }

  // Called when a bed is deleted. Uses the EXISTING client: if there is none,
  // nothing is in progress that needs stopping, and creating one here would throw
  // on a fresh install without an address.
  forgetBed(mac) {
    if (this._proxy) this._proxy.forget(mac);
  }

  resetProxy() {
    // A running update keeps its updater: the settings page follows the job there.
    if (!this._firmware || !this._firmware.busy) this._firmware = null;
    const pending = this._destroyProxy('Proxy setting changed, disconnecting the existing client');
    // Fire-and-forget is fine here: a settings change is not urgent.
    pending.catch((error) => this.error('Disconnecting the proxy client failed', error));
  }

  async _destroyProxy(reason) {
    if (!this._proxy) return;
    const previous = this._proxy;
    this._proxy = null;
    if (reason) this.log(reason);
    await previous.destroy();
  }

  async onUninit() {
    // MUST be awaited: without it Homey kills the process before the BLE disconnect
    // has been sent, and the bed keeps the link, which locks out the remote until
    // the ESP's own timeout. Happens on every app update.
    await this._destroyProxy('The app is stopping, disconnecting the proxy client')
      .catch((error) => this.error('Disconnect on shutdown failed', error));
  }

  // ---- Firmware and diagnostics on the proxy ----------------------------

  // Short-lived ESPHome session. Used by the test, the diagnostics and the firmware
  // check: none of them should inherit the beds' BLE session, and a session left
  // open costs memory on an ESP32 that has little of it.
  async _withClient(fn, { timeoutMs = 8000 } = {}) {
    const { host, port, key } = resolveProxyConfig(this.homey.settings);
    if (!host) throw problem('noProxy');

    const client = new EsphomeApiClient({
      host,
      port,
      encryptionKey: cleanKey(key) || null,
      clientInfo: 'homey-linak-bed-diag',
      log: () => {},
    });
    // An 'error' without a listener throws and takes down the whole app.
    client.on('error', () => {});
    try {
      await client.connect({ timeoutMs });
      return await fn(client);
    } finally {
      await client.close().catch(() => {});
    }
  }

  // Everything the settings page shows about the board, fetched in one session. The
  // sensors are optional: older firmware has no chip temperature, and then null is
  // more correct than a made-up number.
  async proxyDiagnostics() {
    return this._withClient(async (client) => {
      const info = await client.deviceInfo();
      const [signal, temperature] = await Promise.all([
        client.wifiSignal({ timeoutMs: 6000 }).catch(() => null),
        client.chipTemperature({ timeoutMs: 6000 }).catch(() => null),
      ]);
      return {
        name: info.friendlyName || info.name,
        model: info.model,
        esphomeVersion: info.esphomeVersion,
        firmwareVersion: info.projectVersion || null,
        firmwareProject: info.projectName || null,
        macAddress: info.macAddress,
        signal: signal === null ? null : Math.round(signal),
        temperature: temperature === null ? null : Math.round(temperature * 10) / 10,
      };
    });
  }

  // The beds' Bluetooth signal as the app last saw it. No BLE happens here: these
  // are stored values, so the call is free, while a fresh measurement occupies the
  // proxy for twelve seconds per bed.
  //
  // The board's own page cannot show this. The beds advertise no service UUID,
  // only the name "Bed 9062" (measured 28.12.2026), and ESPHome's ble_rssi cannot
  // look up by name. A published firmware knows no MAC addresses, so the list
  // belongs here.
  // Measures every bed now, instead of waiting for the next scheduled scan.
  // Fire and forget on purpose: a scan takes twelve seconds per bed, and a POST
  // held open that long is cut off by Homey's own timeout. The page watches the
  // timestamps in bedSignals() to see when the answer has landed.
  measureBeds() {
    let beds = [];
    try {
      beds = this.homey.drivers.getDriver('bed').getDevices();
    } catch (error) {
      return 0;
    }
    // The beds take turns: every scan goes through the same queue in the proxy,
    // so each bed adds its own twelve seconds, plus the WiFi reading after it.
    for (const bed of beds) {
      Promise.resolve(bed.measureStatus()).catch((error) =>
        this.log('[beds] measurement failed:', (error && error.message) || error));
    }
    return beds.length;
  }

  bedSignals() {
    let beds = [];
    try {
      beds = this.homey.drivers.getDriver('bed').getDevices();
    } catch (error) {
      return [];
    }

    return beds.map((bed) => {
      const at = Number(bed.getStoreValue('signalAt')) || null;
      const rssi = bed.getCapabilityValue('linak_bed_signal');
      return {
        name: bed.getName(),
        mac: String(bed.getStoreValue('mac') || bed.getData().id).toUpperCase(),
        rssi: Number.isFinite(rssi) ? rssi : null,
        at,
        available: bed.getAvailable(),
      };
    }).sort((a, b) => (b.rssi === null ? -Infinity : b.rssi) - (a.rssi === null ? -Infinity : a.rssi));
  }

  // The updater lives on the app, not on the device: the proxy is shared by both
  // beds, and two beds must not be able to each send their own image to one board.
  firmware() {
    if (!this._firmware) {
      this._firmware = new FirmwareUpdater({
        board: {
          host: () => resolveProxyConfig(this.homey.settings).host,
          info: () => this._withClient((client) => client.deviceInfo()),
          ready: () => this._refuseWhileMoving(),
          hold: (on) => (on
            ? this._destroyProxy('Firmware: releasing the proxy while the board is updated')
            : Promise.resolve()),
          back: (ms) => this._waitForProxy(ms),
          language: () => this.homey.i18n.getLanguage(),
          auto: {
            read: () => this.homey.settings.get(SETTING_AUTO) || null,
            write: (value) => this.homey.settings.set(SETTING_AUTO, value),
            // Homey's own time zone, not the container's. A user who picks 04 means four
            // o'clock at home.
            hour: () => this._hourHere(),
          },
          // An update that happens at night must not happen silently: without this the
          // board would change version under the user's feet.
          notify: async (kind, version) => {
            // The timeline, and a Flow card for the same moment. The card is
            // what lets the user send the message themselves, as a critical
            // notification or anywhere else, instead of taking what we write.
            const cardId = kind === 'installed'
              ? 'linak_bed_firmware_updated'
              : 'linak_bed_firmware_available';
            this.homey.flow.getTriggerCard(cardId)
              .trigger({ version: String(version || '') })
              .catch((error) => this.error(`${cardId} failed`, error.message));

            const message = noticeFor(kind, version, this.homey.i18n.getLanguage());
            if (message) await this.homey.notifications.createNotification({ excerpt: message });
          },
        },
        log: (...args) => this.log('[firmware]', ...args),
      });
    }
    return this._firmware;
  }

  /** The current hour in Homey's time zone, 0-23. */
  _hourHere() {
    try {
      const timeZone = this.homey.clock.getTimezone();
      return Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: timeZone }).format(new Date()));
    } catch (error) {
      // The process itself runs in UTC, so its own clock would start an update in
      // the middle of someone's evening. No hour matches null: the update waits.
      this.error('Could not read the time zone, the scheduled update waits', error);
      return null;
    }
  }

  // The automation needs someone to knock. The quarter hour is for the time of
  // day: the actual lookup on the network happens at most once an hour, and only
  // when the user has turned it on. When off, this costs nothing.
  _startFirmwareClock() {
    this.homey.setInterval(() => {
      this.firmware().tick().catch((error) => this.error('Automatic firmware check failed', error));
    }, 15 * 60 * 1000);
  }

  // The board restarts in the middle of an update. Do that while a motor is running
  // and the bed is left in an arbitrary position with the link broken.
  _refuseWhileMoving() {
    for (const driverId of ['bed', 'all_beds']) {
      let devices = [];
      try {
        devices = this.homey.drivers.getDriver(driverId).getDevices();
      } catch (error) {
        continue;
      }
      for (const device of devices) {
        if (typeof device.isMoving === 'function' && device.isMoving()) {
          throw Object.assign(new Error('a bed is moving'), { code: 'BUSY' });
        }
      }
    }
  }

  // Waits for the board to answer again after the restart. Asks rarely: each
  // attempt is a TCP connection to a board that is still starting up.
  async _waitForProxy(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    // The board is down anyway for the first seconds after taking the image.
    await new Promise((resolve) => this.homey.setTimeout(resolve, 10000));
    while (Date.now() < deadline) {
      try {
        return await this._withClient((client) => client.deviceInfo(), { timeoutMs: 6000 });
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => this.homey.setTimeout(resolve, 5000));
      }
    }
    throw Object.assign(new Error(`the board did not come back: ${(lastError && lastError.message) || 'unknown'}`), { code: 'NOT_BACK' });
  }

  registerFlowCards() {
    this.homey.flow
      .getActionCard('linak_bed_move')
      .registerRunListener(({ device, section, duration }) =>
        device.runMotor(section, Number(duration)));

    this.homey.flow
      .getActionCard('linak_bed_stop_action')
      .registerRunListener(({ device }) => device.stopMovement());

    this.homey.flow
      .getActionCard('linak_bed_light')
      .registerRunListener(({ device, state }) => device.setLight(state === 'on'));

    // Positions. Flat is the anchor: both motors to their end stops, and from there
    // known run times are repeatable without the bed reporting anything.
    this.homey.flow
      .getActionCard('linak_bed_flat')
      .registerRunListener(({ device }) => device.goFlat());

    this.homey.flow
      .getActionCard('linak_bed_preset')
      .registerRunListener(({ device, back, leg }) =>
        device.goToPosition({ back: Number(back), leg: Number(leg) }));

    this.homey.flow
      .getConditionCard('linak_bed_condition_light')
      .registerRunListener(({ device }) => device.lightIsOn());

    // The threshold lives in the flow, not in the device: two flows can follow the
    // same bed with different levels. The device sends both the new and the previous
    // value, and here it is decided whether this particular measurement crossed this
    // particular level.
    this.homey.flow
      .getDeviceTriggerCard('linak_bed_signal_below')
      .registerRunListener((args, state) => crossedBelow(state, args.level));

    this.homey.flow
      .getConditionCard('linak_bed_condition_signal_below')
      .registerRunListener(({ device, level }) => device.signalBelow(level));

    this.homey.flow
      .getConditionCard('linak_bed_condition_moving')
      .registerRunListener(({ device }) => device.isMoving());

    this.homey.flow
      .getConditionCard('linak_bed_condition_error')
      .registerRunListener(({ device }) => device.isInError());

    // The measurement takes twelve seconds and therefore returns at once, like the
    // button.
    this.homey.flow
      .getActionCard('linak_bed_measure')
      .registerRunListener(({ device }) => device.refreshStatus());

    // Same job as the Repair screen, available to a flow.
    this.homey.flow
      .getActionCard('linak_bed_reset_connection')
      .registerRunListener(({ device }) => device.resetConnection());
  }
}

module.exports = LinakBedApp;
