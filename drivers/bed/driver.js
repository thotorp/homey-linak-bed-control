'use strict';

const Homey = require('homey');
const { isLinakBed } = require('../../lib/linak-bed-protocol');
const { problem } = require('../../lib/messages');
const {
  SETTING_HOST, SETTING_PORT, SETTING_KEY,
  cleanKey, isValidHost, isValidKey, isValidPort, resolveProxyConfig,
} = require('../../lib/proxy-config');

class BedDriver extends Homey.Driver {
  // The proxy address is collected during pairing instead of being hidden in
  // the app settings. It is app-wide, so it is stored in the same place as
  // before: pairing is just the first place the user gets the chance to set it.
  async onPair(session) {
    // The views have no locales/ folder to look things up in, so they carry
    // their own texts. Homey.getLanguage does not exist in a pairing view, so
    // the language has to come from here, or the view guesses the browser's.
    session.setHandler('getLanguage', () => this.homey.i18n.getLanguage());

    session.setHandler('getProxy', () => {
      const { host, port, key } = resolveProxyConfig(this.homey.settings);
      return { host: host || '', port, key: key || '' };
    });

    session.setHandler('testProxy', ({ host, port, key }) =>
      this.homey.app.testProxyConnection(host, port, key));

    session.setHandler('saveProxy', async ({ host, port, key }) => {
      const address = String(host || '').trim();
      const number = Number(port);
      const secret = cleanKey(key);
      if (!isValidHost(address)) throw this.homey.app.userError(problem('badAddress'));
      if (!isValidPort(number)) throw this.homey.app.userError(problem('badPort'));
      if (!isValidKey(secret)) throw this.homey.app.userError(problem('badKey'));
      // Writing these two settings makes app.js throw away the cached client,
      // so the scan that follows goes to the address that was just set.
      await this.homey.settings.set(SETTING_HOST, address);
      await this.homey.settings.set(SETTING_PORT, number);
      await this.homey.settings.set(SETTING_KEY, secret);
      this.log('Proxy address set during pairing', { host: address, port: number });
      return true;
    });

    // MUST be registered explicitly. The templates do not call
    // onPairListDevices themselves when you reach them from a custom view: they
    // just show an empty list, with no error anywhere.
    session.setHandler('list_devices', () => this.onPairListDevices());

    // The search view needs more than the list: it has to tell "found no bed"
    // apart from "found the bed, but it was added before". The template shows
    // the same empty screen in both cases, and they call for completely
    // different action from the user: redo the power cut, versus nothing.
    session.setHandler('search_beds', async () => {
      const devices = await this.onPairListDevices();
      return { devices, seen: this._lastSeen, known: this._lastKnown };
    });

    // "I do not see my bed": show EVERYTHING the proxy hears, not only what
    // matches the recognition.
    //
    // The name pattern "Bed 5406" is confirmed on TD5, but we do not know that
    // every LINAK box advertises like this, and a bed that does not match is
    // invisible today even though it would have worked. This only became safe
    // once pairing got a real connection test: if the user picks something that
    // is not a LINAK bed, the probe fails, and nothing is added.
    session.setHandler('search_all', async () => {
      const devices = await this.onPairListDevices({ includeUnknown: true });
      return { devices, seen: this._lastSeen, known: this._lastKnown };
    });

    // Pairing never connected to the bed, it only listened for advertisements.
    // So a bed could be added without trouble and still refuse all control,
    // because the three-minute window after the power cut had closed before the
    // user got to the first button press. Now a real connection is tried while
    // the user is still standing by the bed, and the error shows up where it
    // can be fixed.
    //
    // A failure is an answer, not an exception: the advice depends on what went
    // wrong, and only the text of an exception reaches the view.
    session.setHandler('probe_bed', async ({ mac, addressType }) => {
      try {
        const result = await this.homey.app.getProxy().probe(mac, { addressType });
        this.log('Pairing probe ok', { mac, rssi: result.rssi, addressType: result.addressType });
        return { ok: true, rssi: result.rssi };
      } catch (error) {
        this.error('The pairing probe failed', error.message);
        const shown = this.homey.app.userError(error);
        return { ok: false, reason: shown.messageKey || null, message: shown.message };
      }
    });
  }

  // Repair. Unlike onPair, this one gets the device in, so the buttons reach
  // the paired bed directly. Homey calls the entry point "Repair"; the view
  // sets its own title.
  //
  // It exists for the three failures that otherwise required a full re-pair
  // (with a two-minute power cut) even though the bed is perfectly healthy: the
  // proxy got a new IP, the session got stuck, or the stored GATT handles are
  // outdated.
  async onRepair(session, device) {
    // The address handling is the same as in pairing, deliberately: one way in
    // to the settings, one validation.
    // The views have no locales/ folder to look things up in, so they carry
    // their own texts. Homey.getLanguage does not exist in a pairing view, so
    // the language has to come from here, or the view guesses the browser's.
    session.setHandler('getLanguage', () => this.homey.i18n.getLanguage());

    session.setHandler('getProxy', () => {
      const { host, port, key } = resolveProxyConfig(this.homey.settings);
      return { host: host || '', port, key: key || '' };
    });

    session.setHandler('testProxy', ({ host, port, key }) =>
      this.homey.app.testProxyConnection(host, port, key));

    session.setHandler('saveProxy', async ({ host, port, key }) => {
      const address = String(host || '').trim();
      const number = Number(port);
      const secret = cleanKey(key);
      if (!isValidHost(address)) throw this.homey.app.userError(problem('badAddress'));
      if (!isValidPort(number)) throw this.homey.app.userError(problem('badPort'));
      if (!isValidKey(secret)) throw this.homey.app.userError(problem('badKey'));
      await this.homey.settings.set(SETTING_HOST, address);
      await this.homey.settings.set(SETTING_PORT, number);
      await this.homey.settings.set(SETTING_KEY, secret);
      this.log('Proxy address set from repair', { host: address, port: number });
      return true;
    });

    session.setHandler('resetConnection', () => device.resetConnection());
    session.setHandler('forgetHandles', () => device.forgetStoredHandles());
    session.setHandler('forgetBond', () => device.forgetBond());
  }

  async onPairListDevices({ includeUnknown = false } = {}) {
    let advertisements;
    try {
      advertisements = await this.homey.app.getProxy().discover({ durationMs: 12000 });
    } catch (error) {
      this.error('The search for beds failed', error.message);
      throw this.homey.app.userError(error);
    }
    const beds = includeUnknown ? advertisements : advertisements.filter(isLinakBed);

    this.log(
      `BLE scan found ${advertisements.length} advertisement(s); `
      + (includeUnknown
        ? 'showing all (the user does not see their bed)'
        : `found ${beds.length} LINAK bed(s)`),
    );

    for (const bed of beds) {
      this.log('Bed candidate', { name: bed.localName, mac: bed.mac, rssi: bed.rssi });
    }

    // Beds that are already paired must be filtered out here. The list_devices
    // template did this for us, but pairing uses a custom view that calls
    // createDevice directly: without this your beds would show up again every
    // time, and one tap would make a duplicate of a device that already works.
    const known = new Set(this.getDevices()
      .map((device) => String(device.getData().id).toUpperCase()));

    const fresh = beds.filter((bed) => !known.has(bed.mac.toUpperCase()));

    if (fresh.length !== beds.length) {
      this.log(`${beds.length - fresh.length} bed(s) already added, left out`);
    }

    // The numbers the search view uses to explain an empty list.
    this._lastSeen = beds.length;
    this._lastKnown = beds.length - fresh.length;

    return fresh.map((bed) => ({
      // rssi is only for the view, so the user can tell their own bed from the
      // neighbour's. The search view removes the field before createDevice.
      rssi: bed.rssi,
      name: bed.localName
        || (includeUnknown
          ? `Bluetooth ${bed.mac}`
          : `LINAK bed ${bed.mac.slice(-5).replace(':', '')}`),
      data: {
        id: bed.mac,
      },
      store: {
        mac: bed.mac,
        // Stored from the advertisement. The address type cannot be derived
        // reliably from the MAC, and the wrong type gives error=256 on connect.
        addressType: bed.addressType,
      },
      settings: {
        macAddress: bed.mac,
        advertisedName: bed.localName || '',
      },
    }));
  }
}

module.exports = BedDriver;
