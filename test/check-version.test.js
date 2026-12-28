'use strict';

// The guard that stops the build when the firmware version has no changelog.
// It catches the one mistake that silently kills the update button:
// firmware that changes without project.version changing.

const test = require('node:test');
const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const modul = import('../webinstall/check-version.mjs');

const yamlMed = (version) => [
  'esphome:',
  '  name: linak-bed-proxy',
  '  project:',
  '    name: torp93.linak_bed_proxy',
  '    # A comment between the name and the version, the way it sits in base.yaml.',
  `    version: "${version}"`,
  '',
  'logger:',
  '  level: INFO',
].join('\n');

const loggMed = (...versjoner) => Object.fromEntries(
  versjoner.map((v) => [v, { en: `what changed in ${v}`, no: `hva som endret seg i ${v}` }]),
);

test('the version is read even with comments between the name and the version', async () => {
  const { versionOf } = await modul;
  assert.strictEqual(versionOf(yamlMed('1.1')), '1.1');
});

test('single quotes work just as well', async () => {
  const { versionOf } = await modul;
  assert.strictEqual(versionOf("project:\n  version: '2.0'"), '2.0');
});

test('a yaml without a project block stops the build', async () => {
  const { versionOf } = await modul;
  assert.throws(() => versionOf('esphome:\n  name: without\n'), /no project version/);
});

test('a version with a changelog passes', async () => {
  const { check } = await modul;
  assert.strictEqual(check(yamlMed('1.1'), loggMed('1.1', '1.0')), '1.1');
});

test('a forgotten changelog stops the build and says what exists', async () => {
  const { check } = await modul;
  assert.throws(
    () => check(yamlMed('1.2'), loggMed('1.1', '1.0')),
    (feil) => /no entry for 1\.2/.test(feil.message) && /1\.1, 1\.0/.test(feil.message),
  );
});

test('a changelog without English text stops the build', async () => {
  const { check } = await modul;
  assert.throws(() => check(yamlMed('1.1'), { 1.1: { no: 'bare norsk' } }), /no English text/);
});

test('the real files in the repo are consistent', async () => {
  const { check } = await modul;
  const rot = join(__dirname, '..');
  const versjon = check(
    readFileSync(join(rot, 'esphome/webinstall/base.yaml'), 'utf8'),
    JSON.parse(readFileSync(join(rot, 'webinstall/changelog.json'), 'utf8')),
  );
  assert.match(versjon, /^\d+(\.\d+){1,3}$/);
});

test('the changelog has all the languages the app shows, in every entry', async () => {
  await modul;
  const rot = join(__dirname, '..');
  const logg = JSON.parse(readFileSync(join(rot, 'webinstall/changelog.json'), 'utf8'));
  const sprak = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
  for (const [versjon, oppslag] of Object.entries(logg)) {
    const mangler = sprak.filter((s) => !oppslag[s]);
    assert.deepStrictEqual(mangler, [], `${versjon} is missing ${mangler.join(', ')}`);
  }
});
