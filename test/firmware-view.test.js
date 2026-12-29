'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('the firmware view under Repair is built from the settings page as it is now', () => {
  execFileSync(process.execPath, [path.join(root, 'tools/build-firmware-view.mjs'), '--check'], { stdio: 'pipe' });
});

test('every call the firmware page makes is answered under Repair', () => {
  const driver = read('drivers/bed/driver.js');
  const repair = driver.slice(driver.indexOf('async onRepair('));
  const view = read('drivers/bed/repair/firmware.html');
  const calls = new Set([...view.matchAll(/Homey\.api\('(?:GET|POST)', '\/(\w+)'/g)].map((found) => found[1]));
  assert.ok(calls.size >= 5, [...calls].join());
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
