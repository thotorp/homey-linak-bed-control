'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { migrateCapabilities } = require('../lib/capability-migration');

// A full teardown and rebuild deletes Insights history and is non-atomic, so the
// contract is that it only happens when the order actually requires it.

function fakeDevice(initial) {
  const caps = [...initial];
  const device = {
    added: [],
    removed: [],
    getCapabilities: () => [...caps],
    hasCapability: (c) => caps.includes(c),
    async addCapability(c) { caps.push(c); device.added.push(c); },
    async removeCapability(c) {
      const i = caps.indexOf(c);
      if (i >= 0) caps.splice(i, 1);
      device.removed.push(c);
    },
    log: () => {},
    error: () => {},
  };
  return device;
}

test('no change gives no calls and returns false', async () => {
  const device = fakeDevice(['a', 'b', 'c']);
  const changed = await migrateCapabilities(device, ['a', 'b', 'c']);
  assert.equal(changed, false);
  assert.equal(device.added.length + device.removed.length, 0);
});

test('a new capability LAST in the list is added incrementally, no teardown', async () => {
  const device = fakeDevice(['a', 'b']);
  const changed = await migrateCapabilities(device, ['a', 'b', 'c']);
  assert.equal(changed, true);
  assert.deepEqual(device.added, ['c']);
  assert.deepEqual(device.removed, []);
  assert.deepEqual(device.getCapabilities(), ['a', 'b', 'c']);
});

test('removal in the middle of the list is incremental, the order is preserved', async () => {
  const device = fakeDevice(['a', 'old', 'b']);
  await migrateCapabilities(device, ['a', 'b']);
  assert.deepEqual(device.removed, ['old']);
  assert.deepEqual(device.added, []);
  assert.deepEqual(device.getCapabilities(), ['a', 'b']);
});

test('a new capability in the MIDDLE of the list triggers a rebuild, with the correct end result', async () => {
  const device = fakeDevice(['a', 'c']);
  await migrateCapabilities(device, ['a', 'b', 'c']);
  // addCapability appends -> [a, c, b] -> wrong order -> full rebuild.
  assert.deepEqual(device.getCapabilities(), ['a', 'b', 'c']);
  assert.ok(device.removed.length >= 2, 'the rebuild removed existing capabilities');
});

test('a pure swap of the order rebuilds', async () => {
  const device = fakeDevice(['b', 'a']);
  const changed = await migrateCapabilities(device, ['a', 'b']);
  assert.equal(changed, true);
  assert.deepEqual(device.getCapabilities(), ['a', 'b']);
});

test('a single failing capability does not take down the rest', async () => {
  const device = fakeDevice(['a']);
  const originalAdd = device.addCapability;
  device.addCapability = async (c) => {
    if (c === 'b') throw new Error('nope');
    return originalAdd(c);
  };
  await migrateCapabilities(device, ['a', 'b', 'c']);
  // 'b' failed, but 'c' should still have been attempted and added.
  assert.ok(device.getCapabilities().includes('c'));
});
