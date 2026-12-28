'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The device classes cannot be loaded here: they require `homey`, which only exists
// on the Homey. But the bug that has actually hit the app is trivial to catch
// statically: a capability listener that points to a method that does not exist.
//
// It happened in 1.0.25: the listener was rewired to refreshStatus(), the method was
// never added, and the result was "this.refreshStatus is not a function" on the
// phone. The code was syntactically flawless the whole time.

// Inherited from Homey's Device: not in the files, but present on the device.
const INHERITED = [
  'getName', 'getData', 'getSetting', 'getSettings', 'setSettings',
  'getStoreValue', 'setStoreValue', 'unsetStoreValue',
  'getCapabilityValue', 'setCapabilityValue', 'hasCapability',
  'getAvailable', 'setAvailable', 'setUnavailable', 'log', 'error',
];

const DEVICES = [
  'drivers/bed/device.js',
  'drivers/all_beds/device.js',
  'drivers/bed_light/device.js',
].map((file) => [file, path.join(__dirname, '..', file)]);

for (const [name, file] of DEVICES) {
  test(`${name}: every capability listener points to a method that exists`, () => {
    const source = fs.readFileSync(file, 'utf8');

    // The methods the class actually defines: "  name(" or "  async name(" at the
    // indentation level of a class body.
    const defined = new Set(
      [...source.matchAll(/^ {2}(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/gm)].map((m) => m[1]),
    );
    for (const method of INHERITED) defined.add(method);

    // The calls the listeners make: this.something(...)
    //
    // The pattern must reach all the way to the ");" that ends the registration. A
    // non-greedy stop at the first parenthesis lands inside "() =>" and never sees
    // the call itself: that variant passed with the method removed.
    const listeners = [...source.matchAll(
      /registerCapabilityListener\(\s*'([^']+)'\s*,([\s\S]*?)\);\r?\n/g,
    )].map(([, capability, body]) => [body, capability]);

    assert.ok(listeners.length > 0, 'found no capability listeners to check');

    for (const [block, capability] of listeners) {
      for (const [, method] of block.matchAll(/this\.([A-Za-z_$][\w$]*)\s*\(/g)) {
        // runOnAll takes a function that calls methods on the BED, not on the group.
        if (method === 'runOnAll') continue;
        assert.ok(
          defined.has(method),
          `${capability} calls this.${method}(), which is not defined in ${name}`,
        );
      }
    }
  });
}

test('the group only calls methods that exist on a bed', () => {
  const group = fs.readFileSync(path.join(__dirname, '..', 'drivers/all_beds/device.js'), 'utf8');
  const bed = fs.readFileSync(path.join(__dirname, '..', 'drivers/bed/device.js'), 'utf8');

  const bedMethods = new Set([
    ...[...bed.matchAll(/^ {2}(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/gm)].map((m) => m[1]),
    ...INHERITED,
  ]);

  // runOnAll((bed) => bed.something(...)): the group remote-controls the beds, so a
  // name that has been changed on the bed must not be left behind here.
  const calls = [...group.matchAll(/\bbed\.([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]);
  assert.ok(calls.length > 0, 'found no calls through to the beds');

  for (const method of new Set(calls)) {
    assert.ok(bedMethods.has(method), `the group calls bed.${method}(), which does not exist on the bed`);
  }
});

// The same class of bug on the other side of pairing: the view sends a name that
// no setHandler listens for. Homey then answers with a timed-out emit and
// nothing in the log that points to the cause, while both HTML and JS are flawless.
//
// onPair and onRepair each have their own set of listeners, so they must be checked
// separately: search_beds only exists in pairing, resetConnection only in repair.
test('every Homey.emit in the pairing views has a setHandler in the driver', () => {
  const driver = fs.readFileSync(path.join(__dirname, '..', 'drivers/bed/driver.js'), 'utf8');

  const split = driver.indexOf('async onRepair(');
  assert.ok(split > 0, 'did not find onRepair in the driver');

  const handlers = (source) => new Set(
    [...source.matchAll(/setHandler\(\s*'([^']+)'/g)].map((m) => m[1]),
  );

  const sections = {
    pair: handlers(driver.slice(0, split)),
    repair: handlers(driver.slice(split)),
  };

  let checked = 0;
  for (const [section, known] of Object.entries(sections)) {
    const dir = path.join(__dirname, '..', 'drivers/bed', section);
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.html'))) {
      const view = fs.readFileSync(path.join(dir, file), 'utf8');
      for (const [, event] of view.matchAll(/Homey\.emit\(\s*'([^']+)'/g)) {
        checked += 1;
        assert.ok(
          known.has(event),
          `${section}/${file} sends '${event}', which no setHandler in ${section} listens for`,
        );
      }
    }
  }

  assert.ok(checked > 0, 'found no Homey.emit in the views to check');
});
// The same class of bug a third time: a card name that does not exist anywhere.
// getDeviceTriggerCard then throws, and without this test a typo in a trigger id
// would only become a line in the device log that nobody reads.
test('every Flow trigger the device fires exists in the manifest', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app.json'), 'utf8'));
  const declared = new Set(((manifest.flow || {}).triggers || []).map((card) => card.id));

  let checked = 0;
  for (const [name, file] of DEVICES) {
    const source = fs.readFileSync(file, 'utf8');
    for (const [, id] of source.matchAll(/_trigger\(\s*'([^']+)'/g)) {
      checked += 1;
      assert.ok(declared.has(id), `${name} fires '${id}', which is not declared in app.json`);
    }
    // And the tokens: a name that is not in the card silently vanishes from the flow.
    for (const [, id, body] of source.matchAll(/_trigger\(\s*'([^']+)'\s*,\s*\{([^}]*)\}/g)) {
      const card = ((manifest.flow || {}).triggers || []).find((c) => c.id === id);
      if (!card) continue;
      const names = new Set((card.tokens || []).map((token) => token.name));
      // Split on commas and take the FIRST name in each part. A simpler pattern reads
      // the value in { command: section } as if it were a token name.
      for (const part of body.split(',')) {
        const match = part.match(/^\s*([A-Za-z_$][\w$]*)\s*(?::|$)/);
        if (!match) continue;
        const key = match[1];
        assert.ok(names.has(key), `${id} gets the token '${key}', which is not in the card`);
      }
    }
  }

  assert.ok(checked > 0, 'found no Flow triggers to check');
});
