'use strict';

// A position is several movements in a row. Stop has to end all of them, not
// only the one that happens to be running: a bed that starts again by itself
// after a stop is the worst thing this app can do. So the real device and the
// real proxy queue are run here, with only the radio replaced.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'homey') return { App: class {}, Device: class {}, Driver: class {} };
  return originalLoad.call(this, request, ...rest);
};
const LinakBedApp = require('../app');
const BedDevice = require('../drivers/bed/device');
const BedDriver = require('../drivers/bed/driver');
const BedLightDriver = require('../drivers/bed_light/driver');
Module._load = originalLoad;

const { TEXTS, problem } = require('../lib/messages');
const { encodeCommand } = require('../lib/linak-bed-protocol');
const BedProxyModule = require('../lib/bed-proxy');

const BedProxy = BedProxyModule.BedProxy || BedProxyModule;
const MAC = 'C0:00:5E:00:53:01';
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const COMMANDS = ['stop', 'bothDown', 'backUp', 'legUp', 'legDown', 'lightOn'];
const nameOf = (payload) => COMMANDS.find((name) => encodeCommand(name).equals(payload)) || payload.toString('hex');

/** The real queue and movement loop, writing to a list instead of a radio. */
function makeProxy(writes) {
  const proxy = new BedProxy({ host: '192.0.2.1', port: 6053, log() {} });
  const note = (payload) => {
    const name = nameOf(payload);
    if (writes[writes.length - 1] !== name) writes.push(name);
  };
  const client = {
    buildGattWriteFrame: (mac, handle, payload) => payload,
    writeRaw: note,
    gattWrite: async (mac, handle, payload) => note(payload),
  };
  proxy._ensureClient = async () => client;
  proxy._openAndWrite = async (_client, mac, type, stored, payload) => {
    const handles = { commandHandle: 1, rssi: -60, addressType: 1 };
    proxy._live.set ? proxy._live.set(mac, handles) : proxy._live.add(mac);
    proxy._handles.set(mac, handles);
    note(payload);
    return handles;
  };
  proxy._scheduleRelease = () => {};
  proxy._release = () => {};
  return proxy;
}

function makeBed({ language = 'en', settings = {}, proxy } = {}) {
  const homey = { i18n: { getLanguage: () => language }, settings: { get: () => null } };
  homey.app = Object.assign(Object.create(LinakBedApp.prototype), { homey, log() {}, error() {} });
  homey.app.getProxy = () => proxy;
  const fired = [];
  const values = { linak_bed_connection: 'idle' };
  const bed = Object.assign(Object.create(BedDevice.prototype), {
    homey,
    _mac: MAC,
    log() {},
    error() {},
    getSetting: (key) => (key in settings ? settings[key] : null),
    getStoreValue: () => null,
    setStoreValue: async () => {},
    getCapabilityValue: (key) => values[key],
    _setConnection: async (state) => { values.linak_bed_connection = state; },
    _rememberHandles: async () => {},
    _rememberAddressType: async () => {},
    _reportSignal: async () => {},
    _markAvailable: async () => {},
    _commandOptions: (options) => options || {},
    _lingerMs: () => 0,
    _onCommandError() {},
    _trigger: (card, tokens) => fired.push([card, tokens]),
  });
  return { bed, fired, values };
}

test('a position runs flat, then the head end, then the foot end', async () => {
  const writes = [];
  const { bed, fired } = makeBed({ proxy: makeProxy(writes), settings: { flatSeconds: 0.2 } });
  await bed.goToPosition({ back: 0.2, leg: 0.2 });
  assert.deepEqual(writes, ['bothDown', 'stop', 'backUp', 'stop', 'legUp', 'stop']);
  assert.deepEqual(fired.filter(([card]) => card === 'linak_bed_stopped_moving').map(([, t]) => t.reason),
    Array(3).fill(TEXTS.reached.en));
});

test('stop during a position ends the whole position, not only the step', async () => {
  const writes = [];
  const { bed, fired, values } = makeBed({ proxy: makeProxy(writes), settings: { flatSeconds: 1 } });
  const position = bed.goToPosition({ back: 1, leg: 1 });
  await wait(250);
  await bed.stopMovement();
  await position;
  await wait(300);
  assert.deepEqual(writes, ['bothDown', 'stop'], 'nothing may be sent after the stop');
  assert.deepEqual(fired.at(-1), ['linak_bed_stopped_moving',
    { section: TEXTS.bothDown.en, reason: TEXTS.stopped.en }]);
  assert.equal(values.linak_bed_connection, 'idle');
});

test('stop between two slices of a long run ends the run', async () => {
  const writes = [];
  const { bed } = makeBed({ proxy: makeProxy(writes), settings: { flatSeconds: 2, maxRunSeconds: 5 } });
  bed.maxRunSeconds = () => 0.2;
  const run = bed.goFlat();
  await wait(500);
  await bed.stopMovement();
  await run;
  const count = writes.length;
  await wait(400);
  assert.equal(writes.length, count);
  assert.equal(writes.at(-1), 'stop');
});

test('a stop that arrives between two steps is not forgotten', async () => {
  const started = [];
  const { bed } = makeBed({
    settings: { flatSeconds: 1 },
    proxy: {
      stop: async () => {},
      sendCommand: async (mac, command, { onStarted }) => {
        started.push(command);
        onStarted();
        return { repeats: 1, rssi: -60, stoppedBy: 'timeout' };
      },
    },
  });
  // The first step is done, and the stop lands before the next one begins.
  bed._markAvailable = async () => { await bed.stopMovement(); };
  await bed.goToPosition({ back: 1, leg: 1 });
  assert.deepEqual(started, ['bothDown']);
});

test('a newer press takes over from a position, and keeps running', async () => {
  const writes = [];
  const { bed } = makeBed({ proxy: makeProxy(writes), settings: { flatSeconds: 1 } });
  const position = bed.goToPosition({ back: 1, leg: 1 });
  await wait(250);
  const press = bed.runMotor('legDown', 0.4);
  await Promise.all([position, press]);
  await wait(200);
  assert.deepEqual(writes, ['bothDown', 'legDown', 'stop']);
});

test('a deleted bed does not start the next step', async () => {
  const writes = [];
  const proxy = makeProxy(writes);
  const { bed } = makeBed({ proxy, settings: { flatSeconds: 1 } });
  bed.homey.app.forgetBed = (mac) => proxy.forget(mac);
  bed._stopSignalRefresh = () => {};
  bed._notifyGroups = () => {};
  bed._notifyLightsGone = () => {};
  const position = bed.goToPosition({ back: 1 });
  await wait(250);
  await bed.onDeleted();
  await position;
  assert.deepEqual(writes, ['bothDown']);
});

test('a moving bed is not reported as silent', async () => {
  const { bed, fired, values } = makeBed({ proxy: { discover: async () => { throw new Error('must not scan'); } } });
  values.linak_bed_connection = 'moving';
  await bed.measureStatus();
  assert.deepEqual(fired, []);
  assert.equal(values.linak_bed_connection, 'moving');
});

test('the connection test in pairing says what went wrong, in the language of the Homey', async () => {
  const handlers = {};
  const { bed } = makeBed({ language: 'no', proxy: { probe: async () => { throw problem('bedRefused', 'raw detail'); } } });
  const driver = Object.assign(Object.create(BedDriver.prototype), { homey: bed.homey, log() {}, error() {} });
  await driver.onPair({ setHandler: (name, fn) => { handlers[name] = fn; } });
  assert.deepEqual(await handlers.probe_bed({ mac: MAC }),
    { ok: false, reason: 'bedRefused', message: TEXTS.bedRefused.no });
});

test('adding a light before any bed says that a bed is missing', async () => {
  const { bed } = makeBed({ language: 'de' });
  bed.homey.drivers = { getDriver: () => ({ getDevices: () => [] }) };
  const driver = Object.assign(Object.create(BedLightDriver.prototype), {
    homey: bed.homey, log() {}, error() {}, getDevices: () => [],
  });
  await assert.rejects(() => driver.onPairListDevices(), { message: TEXTS.noBeds.de });
});
