'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { BedProxy } = require('../lib/bed-proxy');

// The queue, ticket and linger logic is where every production bug in the app's
// history has lived. The fake client lets us test it without a bed or a proxy.

const MAC = 'D7:CC:F2:D7:8A:4E';
const HANDLES = { commandHandle: 16, statusHandle: 18, statusCccdHandle: 19, dpgHandle: 22 };

class FakeClient extends EventEmitter {
  constructor() {
    super();
    this.isConnected = true;
    this.calls = [];                 // [name, ...args] in call order
    this.failNextWrites = 0;         // number of gattWrite calls that should fail
    this.failWriteWith = -1;         // attError carried by the failing writes
    this.writes = [];                // { mac, handle, hex }: who got what
    this.frames = [];                // { mac, hex } from buildGattWriteFrame
  }

  _note(name, ...args) { this.calls.push([name, ...args]); }
  count(name) { return this.calls.filter(([n]) => n === name).length; }

  async connect() { this._note('connect'); return {}; }
  _acquireAdvertisements() { this._note('advAcquire'); }
  _releaseAdvertisements() { this._note('advRelease'); }
  async scan() { this._note('scan'); return []; }
  async waitForDevice(mac) { this._note('waitForDevice', mac); return { rssi: -60, addressType: 1 }; }
  async bleConnect(mac, options) { this._note('bleConnect', mac, options); return { mtu: 23 }; }
  async blePair(mac) { this._note('blePair', mac); }
  async bleUnpair(mac) { this._note('bleUnpair', mac); }
  bleDisconnect(mac) { this._note('bleDisconnect', mac); }
  async getServices() { this._note('getServices'); return []; }

  async gattWrite(mac, handle, data) {
    const hex = Buffer.from(data).toString('hex');
    this._note('gattWrite', handle, hex);
    this.writes.push({ mac, handle, hex });
    if (this.failNextWrites > 0) {
      this.failNextWrites--;
      const err = new Error(`The bed rejected a command (handle 16, error=${this.failWriteWith})`);
      err.attError = this.failWriteWith;
      throw err;
    }
  }

  buildGattWriteFrame(mac, handle, data) {
    const hex = Buffer.from(data).toString('hex');
    this._note('buildFrame', handle, hex);
    this.frames.push({ mac, hex });
    return Buffer.from(data);
  }

  writeRaw() { this._note('writeRaw'); }
  async close() { this._note('close'); }
}

function makeProxy() {
  const client = new FakeClient();
  let created = 0;
  const proxy = new BedProxy({
    host: 'fake',
    createClient: () => { created++; return client; },
  });
  return { proxy, client, createdCount: () => created };
}

// The commands use stored handles and a known address type, as in normal operation.
const OPTS = { addressType: 1, storedHandles: HANDLES, lingerMs: 0 };

test('motor command: first write with response, the rest raw frames, final stop', async () => {
  const { proxy, client } = makeProxy();
  const result = await proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 0.35 });

  assert.equal(result.stoppedBy, 'tidsgrense');
  assert.ok(result.repeats >= 3, `expected several repetitions, got ${result.repeats}`);
  assert.equal(client.count('buildFrame'), 1, 'the frame is built exactly once');
  assert.ok(client.count('writeRaw') >= 2, 'repetitions are sent as raw frames');
  // The first write (0900) and the final stop (ff00) are sent with response.
  const writes = client.calls.filter(([n]) => n === 'gattWrite').map(([, , hex]) => hex);
  assert.deepEqual(writes, ['0900', 'ff00']);
  // Known address type -> no waiting for advertisements. And ALWAYS without cache:
  // with-cache caused an immediate disconnect loop in production (reverted in v0.10.1).
  assert.equal(client.count('waitForDevice'), 0);
  assert.ok(!client.calls.find(([n]) => n === 'bleConnect')[2].useCache, 'must connect without cache');
});

test('a new press replaces the one that is running', async () => {
  const { proxy } = makeProxy();
  const first = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 });
  await new Promise((r) => setTimeout(r, 120));
  const second = proxy.sendCommand(MAC, 'legDown', { ...OPTS, durationSeconds: 0.25 });

  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.stoppedBy, 'erstattet', 'the old movement was replaced');
  assert.equal(b.stoppedBy, 'tidsgrense', 'the new one ran to completion');
});

test('only the newest of several queued presses runs', async () => {
  const { proxy } = makeProxy();
  const first = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 0.3 });
  const second = proxy.sendCommand(MAC, 'backUp', { ...OPTS, durationSeconds: 0.3 });
  const third = proxy.sendCommand(MAC, 'bothDown', { ...OPTS, durationSeconds: 0.25 });

  const [a, b, c] = await Promise.all([first, second, third]);
  assert.equal(a.stoppedBy, 'erstattet');
  assert.equal(b.repeats, 0, 'the middle press never ran');
  assert.equal(b.stoppedBy, 'erstattet');
  assert.equal(c.stoppedBy, 'tidsgrense');
});

test('stop with nothing to stop is a no-op without connecting', async () => {
  const { proxy, createdCount } = makeProxy();
  const result = await proxy.stop(MAC, { lingerMs: 20000 });
  assert.equal(result.noop, true);
  assert.equal(createdCount(), 0, 'no client was created');
});

test('stop interrupts what is running', async () => {
  const { proxy } = makeProxy();
  const moving = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 });
  await new Promise((r) => setTimeout(r, 120));

  const stop = await proxy.stop(MAC, { lingerMs: 0 });
  const result = await moving;

  assert.equal(stop.interrupted, true);
  assert.equal(result.stoppedBy, 'stopp');
});

test('after stop nothing moves, neither running nor queued presses', async () => {
  const { proxy, client } = makeProxy();
  // The user presses up, then down, then stop, in quick succession. Whichever
  // press managed to start, NOTHING may keep running after stop.
  const first = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 });
  const second = proxy.sendCommand(MAC, 'legDown', { ...OPTS, durationSeconds: 5 });
  await new Promise((r) => setTimeout(r, 60));
  await proxy.stop(MAC, { lingerMs: 0 });

  const [a, b] = await Promise.all([first, second]);
  assert.notEqual(a.stoppedBy, 'tidsgrense', 'the first press did not run out its time');
  assert.notEqual(b.stoppedBy, 'tidsgrense', 'the second press did not run out its time');

  // And no more movement frames are written after the stop has landed.
  const writesAtStop = client.count('writeRaw');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(client.count('writeRaw'), writesAtStop, 'no writes after stop');
});

test('light during movement goes through the side channel, not queued behind it', async () => {
  const { proxy, client } = makeProxy();
  const started = Date.now();
  const moving = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 0.6 });
  await new Promise((r) => setTimeout(r, 150));

  const light = await proxy.sendCommand(MAC, 'lightOn', OPTS);
  const lightDoneAfter = Date.now() - started;

  assert.equal(light.repeats, 1);
  assert.ok(lightDoneAfter < 500, `the light did not wait for the movement (${lightDoneAfter} ms)`);

  const result = await moving;
  assert.equal(result.stoppedBy, 'tidsgrense', 'the movement was NOT interrupted by the light');
  const writes = client.calls.filter(([n]) => n === 'gattWrite').map(([, , hex]) => hex);
  assert.ok(writes.includes('9200'), 'the light command was actually written');
});

test('the advertisement subscription follows the BLE session and is released AFTER disconnect', async () => {
  // Proven against hardware 2026-08-14: without an active subscription ESPHome
  // tears down the connection attempt immediately. And if the subscription is
  // released BEFORE disconnect, it tears down the link. Both invariants are locked here.
  const { proxy, client } = makeProxy();
  await proxy.sendCommand(MAC, 'lightOn', OPTS);   // lingerMs 0 -> full cycle

  const names = client.calls.map(([n]) => n);
  const acquire = names.indexOf('advAcquire');
  const connect = names.indexOf('bleConnect');
  const disconnect = names.indexOf('bleDisconnect');
  const release = names.indexOf('advRelease');

  assert.ok(acquire >= 0 && acquire < connect, 'subscribe BEFORE connecting');
  assert.ok(disconnect >= 0, 'BLE is disconnected');
  assert.ok(release > disconnect, 'the subscription is released AFTER the BLE disconnect');
  assert.equal(client.count('advAcquire'), client.count('advRelease'), 'balanced refcount');
});

test('a failed connection releases the subscription again', async () => {
  const { proxy, client } = makeProxy();
  client.bleConnect = async () => { throw new Error('BLE connection refused (error=62)'); };
  await assert.rejects(proxy.sendCommand(MAC, 'lightOn', OPTS));
  assert.equal(client.count('advAcquire'), client.count('advRelease'), 'no leak on failure');
});

// A movement command is not idempotent: written twice, the bed may move further
// than the user asked for. The only permitted retry is after ATT 5
// (Insufficient Authentication), which means the write was REJECTED, not executed.

test('a fresh session does not replay a movement command that failed', async () => {
  const { proxy, client } = makeProxy();
  client.failNextWrites = 1;
  client.failWriteWith = -1;        // local ESP error: the outcome is unknown

  await assert.rejects(
    proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 }),
    /rejected a command/,
  );

  const movement = client.writes.filter((w) => w.hex === '0900');
  assert.equal(movement.length, 1, 'the movement was attempted exactly once');
  assert.equal(client.count('writeRaw'), 0, 'no repetitions were sent');
});

test('ATT 5 bonds again and rewrites: that write was rejected, not executed', async () => {
  const { proxy, client } = makeProxy();
  client.failNextWrites = 1;
  client.failWriteWith = 5;

  const result = await proxy.sendCommand(MAC, 'lightOn', OPTS);
  assert.equal(result.repeats, 1);
  assert.equal(client.count('blePair'), 2, 'bonding was done again');
  assert.equal(client.writes.filter((w) => w.hex === '9200').length, 2);
});

test('two beds are isolated: commands do not cross, and one does not interrupt the other', async () => {
  const OTHER = 'F9:A0:BE:5F:BF:A6';
  const { proxy, client } = makeProxy();

  const a = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 0.4 });
  const b = proxy.sendCommand(OTHER, 'backDown', { ...OPTS, durationSeconds: 0.4 });
  const [ra, rb] = await Promise.all([a, b]);

  // The ticket logic is per bed: neither of them should have been "erstattet".
  assert.equal(ra.stoppedBy, 'tidsgrense');
  assert.equal(rb.stoppedBy, 'tidsgrense');

  // And each bed got only its own bytes.
  const forA = client.writes.concat(client.frames).filter((w) => w.mac === MAC).map((w) => w.hex);
  const forB = client.writes.concat(client.frames).filter((w) => w.mac === OTHER).map((w) => w.hex);
  assert.ok(forA.includes('0900') && !forA.includes('0a00'), 'bed A got only its command');
  assert.ok(forB.includes('0a00') && !forB.includes('0900'), 'bed B got only its command');
  assert.equal(client.calls.filter(([n]) => n === 'bleConnect').length, 2, 'one session per bed');
});

test('stop on one bed does not touch the other', async () => {
  const OTHER = 'F9:A0:BE:5F:BF:A6';
  const { proxy } = makeProxy();

  const a = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 });
  const b = proxy.sendCommand(OTHER, 'legUp', { ...OPTS, durationSeconds: 0.4 });
  await new Promise((r) => setTimeout(r, 120));
  await proxy.stop(MAC, { lingerMs: 0 });

  assert.equal((await a).stoppedBy, 'stopp');
  assert.equal((await b).stoppedBy, 'tidsgrense', 'the other bed ran to completion');
});

test('two simultaneous commands give ONE TCP connection, not two', async () => {
  const OTHER = 'F9:A0:BE:5F:BF:A6';
  const { proxy, client, createdCount } = makeProxy();

  // Both hit _ensureClient before the first has finished: this is the race that
  // would otherwise give two sockets against the same proxy.
  await Promise.all([
    proxy.sendCommand(MAC, 'lightOn', OPTS),
    proxy.sendCommand(OTHER, 'lightOn', OPTS),
  ]);

  assert.equal(createdCount(), 1, 'exactly one client was created');
  assert.equal(client.count('connect'), 1, 'exactly one connection');
});

test('100 rapid presses: all settle, only the last one runs, the queue does not grow', async () => {
  const { proxy, client } = makeProxy();

  const presses = [];
  for (let i = 0; i < 100; i++) {
    presses.push(proxy.sendCommand(MAC, i % 2 ? 'legUp' : 'legDown',
      { ...OPTS, durationSeconds: i === 99 ? 0.25 : 5 }));
  }

  const results = await Promise.all(presses);   // none hang, none throw
  const ran = results.filter((r) => r.repeats > 0);

  assert.equal(results.length, 100);
  assert.equal(ran.length, 1, 'exactly one press moved the bed');
  assert.equal(results[99].stoppedBy, 'tidsgrense', 'the last press is the one that ran');
  assert.ok(client.count('bleConnect') <= 2, `few connections, not 100 (${client.count('bleConnect')})`);

  // The queue is per bed: one chain, not 100 accumulated ones.
  assert.equal(proxy._queues.size, 1);
  assert.equal(proxy._running.size, 0, 'nothing is left running');
});

test('ATT 1 discards the stored handles and does not replay the command', async () => {
  const { proxy, client } = makeProxy();
  client.failNextWrites = 1;
  client.failWriteWith = 1;                    // Invalid Handle

  await assert.rejects(proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 }));

  assert.equal(client.writes.filter((w) => w.hex === '0900').length, 1, 'no replay');
  assert.equal(proxy._handles.has(MAC), false, 'the handle cache was thrown away');
});

test('handles from one bed are never used on another', async () => {
  const OTHER = 'F9:A0:BE:5F:BF:A6';
  const { proxy, client } = makeProxy();

  // Bed A has stored handles at 16. Bed B discovers its own, which are
  // somewhere else: the two must not be able to get mixed up.
  client.getServices = async () => ([{
    uuid: '99fa0001338a10248a49009c0215f78a',
    characteristics: [{ uuid: '99fa0002338a10248a49009c0215f78a', handle: 41, descriptors: [] }],
  }]);

  await proxy.sendCommand(MAC, 'lightOn', OPTS);                              // handles = 16
  await proxy.sendCommand(OTHER, 'lightOn', { ...OPTS, storedHandles: null }); // discovers 41

  assert.equal(proxy._handles.get(MAC).commandHandle, 16);
  assert.equal(proxy._handles.get(OTHER).commandHandle, 41);
  assert.deepEqual(client.writes.filter((w) => w.mac === MAC).map((w) => w.handle), [16]);
  assert.deepEqual(client.writes.filter((w) => w.mac === OTHER).map((w) => w.handle), [41]);
});

// Deleting a bed. The proxy knows nothing about Homey devices, so without forget()
// the movement would continue to the safety limit after the device was gone.

test('without forget() the movement would continue after deletion: the defect', async () => {
  const { proxy, client } = makeProxy();
  const moving = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 });
  await new Promise((r) => setTimeout(r, 150));

  // No forget: this is the state as it was before the fix.
  const at = client.count('writeRaw');
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(client.count('writeRaw') > at, 'the motor is still being driven');

  await proxy.stop(MAC, { lingerMs: 0 });   // clean up after the test
  await moving;
});

test('forget() stops the movement at once and releases the session', async () => {
  const { proxy, client } = makeProxy();
  const moving = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 });
  await new Promise((r) => setTimeout(r, 150));

  proxy.forget(MAC);

  const result = await moving;
  assert.equal(result.stoppedBy, 'slettet');

  // No writes after the bed has been released.
  const at = client.count('writeRaw');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(client.count('writeRaw'), at, 'the motor is not driven any further');

  assert.equal(proxy._live.has(MAC), false, 'the BLE session is released');
  assert.equal(proxy._running.has(MAC), false);
  assert.equal(proxy._handles.has(MAC), false);
  assert.ok(client.count('bleDisconnect') >= 1, 'the link was disconnected');
});

test('forget() does not reconnect just to send stop', async () => {
  const { proxy, createdCount } = makeProxy();
  proxy.forget(MAC);                       // nothing running, no session
  assert.equal(createdCount(), 0, 'no client was created');
});

test('forget() is idempotent', async () => {
  const { proxy } = makeProxy();
  const moving = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 });
  await new Promise((r) => setTimeout(r, 120));

  assert.doesNotThrow(() => { proxy.forget(MAC); proxy.forget(MAC); proxy.forget(MAC); });
  assert.equal((await moving).stoppedBy, 'slettet');
  assert.doesNotThrow(() => proxy.forget(MAC));
});

test('deletion in the middle of a series of presses lets none of them keep running', async () => {
  // The second press takes over at once (the ticket logic), so THAT is the one
  // running when the deletion arrives. The point is that neither survives it.
  const { proxy, client } = makeProxy();
  const first = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 });
  const second = proxy.sendCommand(MAC, 'legDown', { ...OPTS, durationSeconds: 5 });
  await new Promise((r) => setTimeout(r, 120));

  proxy.forget(MAC);
  const [a, b] = await Promise.all([first, second]);

  assert.notEqual(a.stoppedBy, 'tidsgrense', 'the first press did not run out its time');
  assert.equal(b.stoppedBy, 'slettet', 'the running press was interrupted by the deletion');

  const at = client.count('writeRaw');
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(client.count('writeRaw'), at, 'no writes after the deletion');
});

test('a press that arrives AFTER deletion does not restart the movement', async () => {
  // The ticket was bumped by forget(), so a press that was already in the chain when
  // the deletion happened is passed over instead of starting the motor afterwards.
  const { proxy } = makeProxy();
  const moving = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 });
  const ticketBefore = proxy._latest.get(MAC);
  await new Promise((r) => setTimeout(r, 100));

  proxy.forget(MAC);
  await moving;

  assert.ok(proxy._latest.get(MAC) > ticketBefore, 'the ticket was invalidated');
});

test('deleting bed A does not touch bed B', async () => {
  const OTHER = 'F9:A0:BE:5F:BF:A6';
  const { proxy, client } = makeProxy();

  const a = proxy.sendCommand(MAC, 'legUp', { ...OPTS, durationSeconds: 5 });
  const b = proxy.sendCommand(OTHER, 'backUp', { ...OPTS, durationSeconds: 0.5 });
  await new Promise((r) => setTimeout(r, 150));

  proxy.forget(MAC);

  assert.equal((await a).stoppedBy, 'slettet');
  assert.equal((await b).stoppedBy, 'tidsgrense', 'bed B ran to completion as normal');

  // B got its own bytes all the way, and only A was disconnected.
  assert.ok(client.writes.some((w) => w.mac === OTHER && w.hex === 'ff00'), 'B got its final stop');
  const disconnects = client.calls.filter(([n]) => n === 'bleDisconnect').map(([, mac]) => mac);
  assert.ok(disconnects.includes(MAC));
});

test('deleting a bed that is standing still does not touch the other', async () => {
  const OTHER = 'F9:A0:BE:5F:BF:A6';
  const { proxy } = makeProxy();
  const b = proxy.sendCommand(OTHER, 'legUp', { ...OPTS, durationSeconds: 0.4 });
  proxy.forget(MAC);                       // A has never done anything
  assert.equal((await b).stoppedBy, 'tidsgrense');
});

// The address type is a guess when the advertisement does not state it, and a
// wrong guess looks exactly like "the bed is outside the pairing window". Hence one more try.

test('a connection refused with 133 is retried with the opposite address type', async () => {
  const { proxy, client } = makeProxy();
  const tried = [];
  client.bleConnect = async (mac, options) => {
    tried.push(options.addressType);
    if (tried.length === 1) {
      const error = new Error('BLE connection refused');
      error.bleError = 133;
      throw error;
    }
    return { mtu: 23 };
  };

  const result = await proxy.sendCommand(MAC, 'lightOn', { ...OPTS, addressType: 1 });
  assert.deepEqual(tried, [1, 0], 'first the stored type, then the opposite one');
  assert.equal(result.addressType, 0, 'the type that worked is reported back');
});

test('other connection errors are not retried', async () => {
  const { proxy, client } = makeProxy();
  let calls = 0;
  client.bleConnect = async () => {
    calls++;
    const error = new Error('the proxy is down');
    error.bleError = 5;
    throw error;
  };

  await assert.rejects(proxy.sendCommand(MAC, 'lightOn', OPTS), /the proxy is down/);
  assert.equal(calls, 1, 'no blind retry on errors that are not about the address type');
});

test('probe connects, bonds and disconnects without moving the bed', async () => {
  const { proxy, client } = makeProxy();
  const result = await proxy.probe(MAC, { addressType: 1, storedHandles: HANDLES });

  assert.equal(client.count('bleConnect'), 1);
  assert.equal(client.count('blePair'), 1, 'the bonding itself is the proof that the bed lets us in');
  assert.equal(client.count('bleDisconnect'), 1, 'the session is closed again');
  assert.equal(client.writes.length, 0, 'no write = the bed does not move');
  assert.equal(client.count('advAcquire'), client.count('advRelease'), 'balanced refcount');
  assert.equal(result.addressType, 1);
});

test('probe lets the error from the bed pass through to pairing', async () => {
  const { proxy, client } = makeProxy();
  client.bleConnect = async () => {
    const error = new Error('The bed did not accept the connection (error 133)');
    error.bleError = 133;
    throw error;
  };

  await assert.rejects(proxy.probe(MAC, { addressType: 1 }), /did not accept/);
});

test('forgetBond closes the session first, then removes the bond', async () => {
  const { proxy, client } = makeProxy();
  await proxy.sendCommand(MAC, 'lightOn', { ...OPTS, lingerMs: 5000 });
  assert.equal(proxy._live.has(MAC), true, 'the linger session is open');

  await proxy.forgetBond(MAC);

  assert.equal(client.count('bleUnpair'), 1);
  assert.equal(proxy._live.has(MAC), false, 'the session is closed');
  assert.equal(proxy._handles.has(MAC), false, 'the handles belonged to the old session');

  // The order is the point: the bond cannot be removed while it is in use.
  const names = client.calls.map(([n]) => n);
  assert.ok(names.indexOf('bleDisconnect') < names.indexOf('bleUnpair'),
    'the disconnect must come before unpair');
});

test('forgetBond does not touch the other bed', async () => {
  const OTHER = 'F9:A0:BE:5F:BF:A6';
  const { proxy, client } = makeProxy();
  await proxy.sendCommand(OTHER, 'lightOn', { ...OPTS, lingerMs: 5000 });

  await proxy.forgetBond(MAC);

  assert.deepEqual(client.calls.filter(([n]) => n === 'bleUnpair').map(([, mac]) => mac), [MAC]);
  assert.equal(proxy._live.has(OTHER), true, "the other bed's session is untouched");
});

test('a dead linger session is reopened automatically with one new attempt', async () => {
  const { proxy, client } = makeProxy();
  // The first command establishes the session and lets it linger.
  await proxy.sendCommand(MAC, 'lightOn', { ...OPTS, lingerMs: 5000 });
  assert.equal(client.count('bleConnect'), 1);

  // The next command hits a reused session where the link is in reality dead.
  client.failNextWrites = 1;
  const result = await proxy.sendCommand(MAC, 'lightOff', { ...OPTS, lingerMs: 0 });

  assert.equal(result.repeats, 1);
  assert.equal(client.count('bleConnect'), 2, 'the session was thrown away and opened again');
});
