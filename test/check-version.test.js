'use strict';

// The guard that stops the build when the firmware version has no changelog.
// It catches the one mistake that silently kills the update button:
// firmware that changes without project.version changing.

const test = require('node:test');
const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const modulePromise = import('../webinstall/check-version.mjs');

const yamlWith = (version) => [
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

const changelogWith = (...versions) => Object.fromEntries(
  versions.map((v) => [v, { en: `what changed in ${v}`, no: `hva som endret seg i ${v}` }]),
);

test('the version is read even with comments between the name and the version', async () => {
  const { versionOf } = await modulePromise;
  assert.strictEqual(versionOf(yamlWith('1.1')), '1.1');
});

test('single quotes work just as well', async () => {
  const { versionOf } = await modulePromise;
  assert.strictEqual(versionOf("project:\n  version: '2.0'"), '2.0');
});

test('a yaml without a project block stops the build', async () => {
  const { versionOf } = await modulePromise;
  assert.throws(() => versionOf('esphome:\n  name: without\n'), /no project version/);
});

test('a version with a changelog passes', async () => {
  const { check } = await modulePromise;
  assert.strictEqual(check(yamlWith('1.1'), changelogWith('1.1', '1.0')), '1.1');
});

test('a forgotten changelog stops the build and says what exists', async () => {
  const { check } = await modulePromise;
  assert.throws(
    () => check(yamlWith('1.2'), changelogWith('1.1', '1.0')),
    (error) => /no entry for 1\.2/.test(error.message) && /1\.1, 1\.0/.test(error.message),
  );
});

test('a changelog without English text stops the build', async () => {
  const { check } = await modulePromise;
  assert.throws(() => check(yamlWith('1.1'), { 1.1: { no: 'bare norsk' } }), /no English text/);
});

test('the real files in the repo are consistent', async () => {
  const { check } = await modulePromise;
  const root = join(__dirname, '..');
  const version = check(
    readFileSync(join(root, 'esphome/webinstall/base.yaml'), 'utf8'),
    JSON.parse(readFileSync(join(root, 'webinstall/changelog.json'), 'utf8')),
  );
  assert.match(version, /^\d+(\.\d+){1,3}$/);
});

test('the changelog has all the languages the app shows, in every entry', async () => {
  await modulePromise;
  const root = join(__dirname, '..');
  const changelog = JSON.parse(readFileSync(join(root, 'webinstall/changelog.json'), 'utf8'));
  const languages = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
  for (const [version, entry] of Object.entries(changelog)) {
    const missing = languages.filter((s) => !entry[s]);
    assert.deepStrictEqual(missing, [], `${version} is missing ${missing.join(', ')}`);
  }
});
