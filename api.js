'use strict';

// The codes from here are translated by the settings page, which has its own
// language tables. That is why `code` is returned and not a finished sentence: an
// error message in English inside a Norwegian page is worse than none.
//
// `text` is set for the errors the app itself can name, already translated: a
// board that does not answer, a missing address, a wrong key.
const failed = (homey, error) => ({
  ok: false,
  code: (error && error.code) || 'OTHER',
  text: homey.app.describe(error),
  message: String((error && error.message) || error || ''),
});

module.exports = {
  // The settings page carries its own language tables, since the app has no
  // locales/ folder. It cannot read the language itself: Homey.getLanguage is not
  // part of the API for a settings view, and it silently fell through to the
  // browser language, so a Norwegian Homey showed an English page.
  async language({ homey }) {
    return { ok: true, language: homey.i18n.getLanguage() };
  },

  // The beds' Bluetooth signal as the app last saw it. Plain stored values, so the
  // page can fetch this on opening without touching the radio.
  async bedSignals({ homey }) {
    return { ok: true, beds: homey.app.bedSignals() };
  },

  // Starts a measurement on every bed and answers at once; see app.js.
  async measureBeds({ homey }) {
    return {
      ok: true,
      beds: homey.app.measureBeds(),
      // What the page shows if the answer never lands.
      silent: homey.app.say('bedSilent'),
      nothing: homey.app.say('nothingAnswered'),
    };
  },

  // Used by the settings page to confirm the address before it is saved. The test
  // itself is in app.js, since pairing uses the same one.
  //
  // A POST, although it changes nothing: the encryption key must travel in the
  // body, since an address is written to logs.
  async testProxy({ homey, body }) {
    const input = body || {};
    return homey.app.testProxyConnection(
      String(input.host || '').trim(),
      Number(input.port || 6053),
      String(input.key || ''),
    );
  },

  // The state of the board: firmware version, WiFi signal and chip temperature.
  async proxyDiagnostics({ homey }) {
    try {
      return { ok: true, ...await homey.app.proxyDiagnostics() };
    } catch (error) {
      return failed(homey, error);
    }
  },

  // Asks the board and the web page. Takes a few seconds; the page shows
  // "checking".
  async firmwareLook({ homey }) {
    try {
      return { ok: true, ...await homey.app.firmware().look() };
    } catch (error) {
      return failed(homey, error);
    }
  },

  // Cheap: answers with what the last check and any running job know, without
  // using the network.
  async firmwareStatus({ homey }) {
    try {
      return { ok: true, ...homey.app.firmware().status() };
    } catch (error) {
      return failed(homey, error);
    }
  },

  // Starts the installation and returns at once. Progress is fetched with
  // firmwareStatus: a POST left open for half a minute would be cut off by Homey's
  // own time limit anyway.
  //
  // With `version` the board is set to exactly that version, even an older one.
  // Without it, what the check found is installed, and only if it is newer.
  async firmwareInstall({ homey, body }) {
    try {
      const version = body && body.version ? String(body.version) : null;
      return { ok: true, ...await homey.app.firmware().install(version) };
    } catch (error) {
      return failed(homey, error);
    }
  },

  // Turns automatic updates on or off. `hour` null means any time.
  async firmwareAuto({ homey, body }) {
    try {
      const hour = body && Number.isInteger(body.hour) ? body.hour : null;
      return { ok: true, ...homey.app.firmware().setAuto({ on: Boolean(body && body.on), hour }) };
    } catch (error) {
      return failed(homey, error);
    }
  },
};
