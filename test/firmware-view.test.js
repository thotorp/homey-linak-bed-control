'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('the views under Repair are built from the settings page as it is now', () => {
  execFileSync(process.execPath, [path.join(root, 'tools/build-repair-views.mjs'), '--check'], { stdio: 'pipe' });
});

test('every call taken from the settings page is answered under Repair', () => {
  const driver = read('drivers/bed/driver.js');
  const repair = driver.slice(driver.indexOf('async onRepair('));
  const view = read('drivers/bed/repair/firmware.html') + read('drivers/bed/repair/connection.html');
  const calls = new Set([...view.matchAll(/Homey\.api\('(?:GET|POST)', '\/(\w+)'/g)].map((found) => found[1]));
  assert.ok(calls.size >= 7, [...calls].join());
  const { api } = JSON.parse(read('app.json'));
  for (const name of calls) {
    assert.ok(repair.includes(`setHandler('${name}'`), `${name} under Repair`);
    assert.ok(api[name], `${name} in app.json`);
  }
});

test('Repair leads to the firmware view', () => {
  const bed = JSON.parse(read('app.json')).drivers.find((driver) => driver.id === 'bed');
  assert.deepEqual(bed.repair.map((view) => view.id), ['connection', 'firmware']);
  assert.match(read('drivers/bed/repair/connection.html'), /Homey\.showView\('firmware'\)/);
});

test('"Earlier versions" holds neither the version on the board nor the update', () => {
  const page = read('settings/index.html').replace(/\r\n/g, '\n');
  const from = page.indexOf('      function renderVersions(found) {');
  const code = page.slice(from, page.indexOf('\n      }\n', from) + 8);
  const shown = (found) => {
    const earlierEl = { style: {} };
    const versionsEl = { innerHTML: '', querySelectorAll: () => [] };
    // eslint-disable-next-line no-new-func
    new Function('earlierEl', 'versionsEl', 'esc', 'T', 'askThenInstall', 'found', `${code}; renderVersions(found);`)(
      earlierEl, versionsEl, String, { fwInstallThis: 'Install' }, () => {}, found,
    );
    return earlierEl.style.display === 'none' ? [] : [...versionsEl.innerHTML.matchAll(/data-version="([^"]+)"/g)].map((v) => v[1]);
  };
  const versions = ['1.3', '1.2', '1.1', '1.0'];
  assert.deepEqual(shown({ state: 'newer', installed: '1.0', latest: '1.1', versions: ['1.1', '1.0'] }), []);
  assert.deepEqual(shown({ state: 'same', installed: '1.1', latest: '1.1', versions: ['1.1', '1.0'] }), ['1.0']);
  assert.deepEqual(shown({ state: 'newer', installed: '1.1', latest: '1.3', versions }), ['1.2', '1.0']);
  assert.deepEqual(shown({ state: 'ahead', installed: '1.6', latest: '1.3', versions }), versions);
  assert.deepEqual(shown(null), []);
});
