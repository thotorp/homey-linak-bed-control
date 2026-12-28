'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { crossedBelow } = require('../lib/signal-threshold');

// The crossing is the whole point of the card. If it fires on every measurement below
// the level, it notifies you every six hours until the bed is moved, and then you
// turn it off instead of fixing the signal.

test('fires when the measurement crosses the level on the way down', () => {
  assert.equal(crossedBelow({ signal: -88, previous: -70 }, -85), true);
  assert.equal(crossedBelow({ signal: -86, previous: -85 }, -85), true);
});

test('does not fire when it was already below', () => {
  assert.equal(crossedBelow({ signal: -90, previous: -88 }, -85), false);
  assert.equal(crossedBelow({ signal: -90, previous: -90 }, -85), false);
});

test('does not fire when the measurement is above the level', () => {
  assert.equal(crossedBelow({ signal: -70, previous: -90 }, -85), false);
  // Exactly at the level is not below it.
  assert.equal(crossedBelow({ signal: -85, previous: -70 }, -85), false);
});

test('the first measurement counts as a crossing', () => {
  assert.equal(crossedBelow({ signal: -90, previous: null }, -85), true);
  assert.equal(crossedBelow({ signal: -90 }, -85), true);
  // But only when it actually is below.
  assert.equal(crossedBelow({ signal: -60, previous: null }, -85), false);
});

test('numbers that are not numbers do not fire', () => {
  assert.equal(crossedBelow({ signal: null, previous: -70 }, -85), false);
  assert.equal(crossedBelow({ signal: -90, previous: -70 }, null), false);
  assert.equal(crossedBelow({}, -85), false);
  assert.equal(crossedBelow(undefined, -85), false);
});

test('the level is per flow, so the same measurement can cross one and not another', () => {
  const measurement = { signal: -88, previous: -70 };
  assert.equal(crossedBelow(measurement, -85), true);
  assert.equal(crossedBelow(measurement, -95), false);
});
