'use strict';

// The proxy address stands in the settings of every bed, but it is one address: the
// beds share a board. So a change on one bed must reach the app and the other beds,
// and a change anywhere else must reach the beds.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'homey') return { App: class {}, Device: class {}, Driver: class {} };
  return originalLoad.call(this, request, ...rest);
};
const LinakBedApp = require('../app');
const BedDevice = require('../drivers/bed/device');
Module._load = originalLoad;

const manifest = require('../app.json');

async function makeHome(stored, language = 'en') {
  const values = { ...stored };
  const settings = new EventEmitter();
  settings.get = (key) => (key in values ? values[key] : null);
  settings.set = (key, value) => { values[key] = value; settings.emit('set', key); };
  const timers = [];
  const beds = [];
  const homey = {
    settings,
    i18n: { getLanguage: () => language },
    drivers: { getDriver: () => ({ getDevices: () => beds }) },
    setTimeout: (run) => { timers.push(run); return timers.length; },
    clearTimeout: (id) => { timers[id - 1] = null; },
  };
  homey.app = Object.assign(Object.create(LinakBedApp.prototype), {
    homey, manifest, log() {}, error() {}, registerFlowCards() {}, _startFirmwareClock() {},
  });
  await homey.app.onInit();
  for (let n = 0; n < 2; n += 1) {
    const own = { proxyHost: '', proxyPort: 6053, proxyKey: '', maxRunSeconds: 45 };
    let busy = false;
    beds.push(Object.assign(Object.create(BedDevice.prototype), {
      homey,
      own,
      written: 0,
      log() {},
      error(...args) { throw new Error(args.join(' ')); },
      getSetting: (key) => own[key],
      async setSettings(next) {
        // As Homey does.
        if (busy) throw new Error('Cannot set Settings while this.onSettings is still pending');
        this.written += 1;
        Object.assign(own, next);
      },
      async userChanges(change) {
        busy = true;
        try {
          await this.onSettings({
            oldSettings: { ...own }, newSettings: { ...own, ...change }, changedKeys: Object.keys(change),
          });
          Object.assign(own, change);
        } finally { busy = false; }
      },
    }));
  }
  const later = async () => { for (const run of timers.splice(0)) if (run) run(); await new Promise(setImmediate); };
  return { homey, beds, values, later };
}

const shown = (bed) => [bed.own.proxyHost, bed.own.proxyPort, bed.own.proxyKey];

test('an address changed on one bed is saved for the app and shown on the other', async () => {
  const { beds, values, later } = await makeHome({ proxyHost: '192.0.2.1', proxyPort: 6053 });
  for (const bed of beds) await bed.showProxySettings();
  assert.deepEqual(beds.map(shown), [['192.0.2.1', 6053, ''], ['192.0.2.1', 6053, '']]);

  await beds[0].userChanges({ proxyHost: ' 192.0.2.7 ' });
  assert.equal(values.proxyHost, '192.0.2.7');
  await later();
  assert.deepEqual(beds.map(shown), [['192.0.2.7', 6053, ''], ['192.0.2.7', 6053, '']]);
});

test('an address changed in the app settings is shown on the beds, once', async () => {
  const { homey, beds, later } = await makeHome({ proxyHost: '192.0.2.1' });
  for (const bed of beds) await bed.showProxySettings();
  const before = beds[0].written;
  homey.settings.set('proxyHost', '192.0.2.8');
  homey.settings.set('proxyPort', 6054);
  homey.settings.set('proxyKey', '');
  await later();
  assert.deepEqual(shown(beds[1]), ['192.0.2.8', 6054, '']);
  assert.equal(beds[0].written, before + 1);
  homey.settings.set('firmwareAuto', { on: true });
  await later();
  assert.equal(beds[0].written, before + 1);
});

test('a wrong address is refused in the language of the Homey, and nothing is saved', async () => {
  const { beds, values } = await makeHome({ proxyHost: '192.0.2.1' }, 'no');
  for (const change of [{ proxyHost: 'not an address' }, { proxyHost: '' }, { proxyKey: 'short' }]) {
    await assert.rejects(beds[0].userChanges({ proxyHost: '192.0.2.1', ...change }), (error) => {
      assert.match(error.message, /[æøå]|adresse|nøkkel/i);
      return true;
    });
  }
  assert.equal(values.proxyHost, '192.0.2.1');
});

test('the other settings of a bed work without an address, and do not touch it', async () => {
  const { beds, values } = await makeHome({});
  await beds[0].userChanges({ maxRunSeconds: 20 });
  assert.equal(beds[0].own.maxRunSeconds, 20);
  assert.equal('proxyHost' in values, false);
});

test('the bed keeps every setting it had, and gains the proxy', () => {
  const bed = manifest.drivers.find((driver) => driver.id === 'bed');
  const ids = bed.settings.flatMap((group) => group.children.map((child) => child.id));
  assert.deepEqual(ids, ['maxRunSeconds', 'lingerSeconds', 'flatSeconds', 'signalAutoRefresh', 'wifiAutoRefresh',
    'readyAutoRefresh', 'signalIntervalMinutes', 'macAddress', 'advertisedName', 'proxyHost', 'proxyPort', 'proxyKey']);
  const proxy = bed.settings.at(-1);
  for (const text of [proxy.label, ...proxy.children.map((child) => child.label), proxy.children[0].hint]) {
    assert.deepEqual(Object.keys(text).sort(), Object.keys(manifest.name).sort());
  }
  assert.equal(proxy.children[2].type, 'password');
});
