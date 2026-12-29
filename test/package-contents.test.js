'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// The Homey CLI packs everything .homeyignore does not name, and it does not read
// .gitignore, so a file git leaves alone can still be packed.
test('the ESPHome folder stays out of the package', () => {
  const ignored = read('.homeyignore').split(/\r?\n/).map((line) => line.trim());
  assert.ok(ignored.includes('esphome/'));
  assert.ok(!ignored.some((line) => line.startsWith('!')), 'nothing may be let back in');
});

test('the encryption key is never put in an address', () => {
  for (const file of ['settings/index.html', 'drivers/bed/pair/proxy.html',
    'drivers/bed/repair/connection.html']) {
    assert.doesNotMatch(read(file), /[?&]key=/, file);
  }
  assert.equal(JSON.parse(read('app.json')).api.testProxy.method, 'POST');
  assert.doesNotMatch(read('api.js'), /query\.key/);
});

test('testProxy reads the address and the key from the body', async () => {
  const api = require('../api.js');
  let seen = null;
  const homey = { app: { testProxyConnection: (...args) => { seen = args; return 'ok'; } } };
  assert.equal(await api.testProxy({
    homey, body: { host: ' 192.168.1.5 ', port: 6054, key: 'abc' }, query: {},
  }), 'ok');
  assert.deepEqual(seen, ['192.168.1.5', 6054, 'abc']);
  await api.testProxy({ homey });
  assert.deepEqual(seen, ['', 6053, '']);
});
