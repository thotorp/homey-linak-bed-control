'use strict';

// What the user reads must be in the language of their Homey, and an hour they
// pick must be an hour where they live. Both are easy to get right for the
// developer and wrong for everyone else, so they are run here as other users.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// `homey` only exists on the Homey. The classes need nothing from it here.
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'homey') return { App: class {}, Device: class {}, Driver: class {} };
  return originalLoad.call(this, request, ...rest);
};
const LinakBedApp = require('../app');
const BedDevice = require('../drivers/bed/device');
const BedLightDevice = require('../drivers/bed_light/device');
Module._load = originalLoad;

const { LANGUAGES, TEXTS, problem, localize, say } = require('../lib/messages');
const manifest = require('../app.json');

function makeHomey(language, timeZone = 'Europe/Oslo') {
  const homey = {
    i18n: { getLanguage: () => language },
    clock: { getTimezone: () => timeZone },
    settings: { get: () => null },
  };
  homey.app = Object.assign(Object.create(LinakBedApp.prototype), { homey, log() {}, error() {} });
  return homey;
}

function makeBed(language, sendCommand) {
  const homey = makeHomey(language);
  homey.app.getProxy = () => ({ sendCommand });
  const fired = [];
  const bed = Object.assign(Object.create(BedDevice.prototype), {
    homey,
    _mac: 'AA:BB:CC:DD:EE:FF',
    log() {},
    error() {},
    getSetting: () => null,
    getCapabilityValue: () => 'idle',
    _setConnection: async () => {},
    _rememberHandles: async () => {},
    _rememberAddressType: async () => {},
    _reportSignal: async () => {},
    _markAvailable: async () => {},
    _commandOptions: (options) => options || {},
    _onCommandError() {},
    _trigger: (card, tokens) => fired.push([card, tokens]),
  });
  return { bed, fired };
}

test('every message exists in every language the app supports', () => {
  assert.deepEqual([...LANGUAGES].sort(), Object.keys(manifest.name).sort());
  for (const [key, entry] of Object.entries(TEXTS)) {
    assert.deepEqual(Object.keys(entry).sort(), [...LANGUAGES].sort(), key);
    for (const language of LANGUAGES) assert.ok(entry[language].trim(), `${key} ${language}`);
  }
});

test('an error is translated, and keeps what the code looks at', () => {
  const error = Object.assign(problem('bedRejected', 'The bed rejected a command (handle 12, error=5)'), { attError: 5 });
  const shown = localize(error, 'de');
  assert.equal(shown.message, TEXTS.bedRejected.de);
  assert.equal(shown.attError, 5);
  assert.equal(shown.cause, error);
  assert.equal(localize(error, 'en'), error, 'the detail is kept in English');
  assert.equal(localize(error, 'nb').message, TEXTS.bedRejected.no, 'Homey says nb in some places');
  assert.equal(localize(error, 'xx'), error, 'an unknown language falls back to English');
});

test('a board that is not there is explained, whatever the network calls it', () => {
  const refused = Object.assign(new Error('connect ECONNREFUSED 10.0.0.2:6053'), { code: 'ECONNREFUSED' });
  assert.equal(localize(refused, 'fr').message, TEXTS.proxySilent.fr);
  assert.equal(localize(refused, 'en').message, TEXTS.proxySilent.en, 'the raw words of the network help nobody');
  const unknown = new Error('something nobody planned for');
  assert.equal(localize(unknown, 'fr'), unknown, 'an unknown error is shown, not hidden');
});

for (const language of ['no', 'de', 'ko']) {
  test(`a failed movement is reported in ${language}, both on the button and in the Flow tags`, async () => {
    const { bed, fired } = makeBed(language, async () => { throw problem('bedSilent', 'Timed out'); });
    await assert.rejects(() => bed.runMotor('backUp', 1), (error) => error.message === TEXTS.bedSilent[language]);
    assert.deepEqual(fired, [['linak_bed_command_failed',
      { command: TEXTS.backUp[language], reason: TEXTS.bedSilent[language] }]]);
  });

  test(`a finished movement says why in ${language}`, async () => {
    const { bed, fired } = makeBed(language, async (mac, command, { onStarted }) => {
      onStarted();
      return { repeats: 3, stoppedBy: 'timeout', rssi: -70 };
    });
    await bed.runMotor('legUp', 1);
    assert.deepEqual(fired, [
      ['linak_bed_started_moving', { section: TEXTS.legUp[language] }],
      ['linak_bed_stopped_moving', { section: TEXTS.legUp[language], reason: TEXTS.timeout[language] }],
    ]);
  });
}

test('English Flow tags are unchanged, so existing Flows that compare them still match', async () => {
  const { bed, fired } = makeBed('en', async (mac, command, { onStarted }) => {
    onStarted();
    return { repeats: 3, stoppedBy: 'stopped', rssi: -70 };
  });
  await bed.runMotor('backUp', 1);
  assert.deepEqual(fired[1][1], { section: 'back up', reason: 'stop was pressed' });
});

test('a light without its bed says so in the user\'s language', async () => {
  const homey = makeHomey('pl');
  homey.drivers = { getDriver: () => ({ getDevices: () => [] }) };
  let message = null;
  const light = Object.assign(Object.create(BedLightDevice.prototype), {
    homey, _mac: 'X', setUnavailable: async (text) => { message = text; },
  });
  await assert.rejects(() => light.setLight(true), (error) => error.message === TEXTS.bedGone.pl);
  assert.equal(message, TEXTS.bedGone.pl);
});

test('the example in a Flow tag is what the tag will actually say', () => {
  const examples = {};
  for (const card of manifest.flow.triggers) {
    for (const token of card.tokens || []) examples[`${card.id}.${token.name}`] = token.example;
  }
  for (const language of LANGUAGES) {
    assert.equal(examples['linak_bed_started_moving.section'][language], say('backUp', language));
    assert.equal(examples['linak_bed_stopped_moving.reason'][language], say('stopped', language));
  }
});

test('the update hour follows the time zone of the Homey, not of the server', (t) => {
  // 10:30 UTC in January: 05 in New York, 11 in Oslo, 16 in India, 19 in Tokyo.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 15, 10, 30) });
  const hour = (timeZone) => makeHomey('en', timeZone).app._hourHere();
  assert.equal(hour('America/New_York'), 5);
  assert.equal(hour('Europe/Oslo'), 11);
  assert.equal(hour('Asia/Kolkata'), 16);
  assert.equal(hour('Asia/Tokyo'), 19);
  // Midnight must be 0, not 24, or an update at 00 never runs.
  t.mock.timers.setTime(Date.UTC(2027, 0, 15, 5, 10));
  assert.equal(hour('America/New_York'), 0);
  // Daylight saving: the same UTC time is another hour in July.
  t.mock.timers.setTime(Date.UTC(2027, 6, 15, 10, 30));
  assert.equal(hour('Europe/Oslo'), 12);
  assert.equal(hour('America/New_York'), 6);
});

test('no hour is better than the wrong hour when the time zone cannot be read', () => {
  assert.equal(makeHomey('en', 'Not/AZone').app._hourHere(), null);
});

test('the settings page gets a translated reason when the board is off or not set up', async () => {
  const api = require('../api');
  const homey = makeHomey('sv');
  homey.app.proxyDiagnostics = async () => { throw Object.assign(new Error('x'), { code: 'EHOSTUNREACH' }); };
  assert.equal((await api.proxyDiagnostics({ homey })).text, TEXTS.proxySilent.sv);
  homey.app.proxyDiagnostics = async () => { throw problem('noProxy'); };
  assert.equal((await api.proxyDiagnostics({ homey })).text, TEXTS.noProxy.sv);
  homey.app.proxyDiagnostics = async () => { throw new Error('unknown'); };
  assert.equal((await api.proxyDiagnostics({ homey })).text, null);
});

test('no text on the settings page is left with a placeholder the page does not fill', () => {
  const page = require('node:fs').readFileSync(require('node:path').join(__dirname, '../settings/index.html'), 'utf8');
  assert.doesNotMatch(page, /\{\{\w+\}\}/);
});

test('the settings page shows the reason the app gives, not the generic sentence', () => {
  const page = require('node:fs').readFileSync(require('node:path').join(__dirname, '../settings/index.html'), 'utf8');
  const source = page.match(/function errorText\(res\) \{[\s\S]*?\n {6}\}/)[0];
  const errorText = new Function('T', `${source}; return errorText;`)({ err_OTHER: 'Generic', err_OFFLINE: 'Offline' });
  assert.equal(errorText({ code: 'OTHER', text: TEXTS.wrongKey.no }), TEXTS.wrongKey.no);
  assert.equal(errorText({ code: 'OFFLINE', text: 'something' }), 'Offline');
  assert.equal(errorText({ code: 'ECONNREFUSED', text: TEXTS.proxySilent.no }), TEXTS.proxySilent.no);
  assert.equal(errorText({ code: 'OTHER', text: null }), 'Generic');
  assert.equal(errorText(null), 'Generic');
});

test('the first pairing step links to the installer, the project and the app in every language', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../drivers/bed/pair/intro.html'), 'utf8');
  for (const address of ['https://thotorp.github.io/homey-linak-bed-control/',
    'https://github.com/thotorp/homey-linak-bed-control', 'https://homey.app/a/com.thomastorp.linak-bed/']) {
    assert.ok(html.includes(`href="${address}"`), address);
  }
  // The address in the first step is made a link by looking for this text.
  for (const [key, text] of [['s1', 'thotorp\\.github\\.io/homey-linak-bed-control'], ['installer', '.+'],
    ['project', 'thotorp/homey-linak-bed-control'], ['store', 'Homey App Store']]) {
    const found = html.match(new RegExp(`^\\s+${key}: ".*${text}.*",\\r?$`, 'gm')) || [];
    assert.equal(found.length, 13, key);
  }
});
