'use strict';

// Vakten som stopper byggingen når firmwareversjonen ikke har en changelog.
// Den fanger den ene feilen som gjør oppdateringsknappen død uten å si fra:
// en firmware som endres uten at project.version gjør det.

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
  '    # En kommentar mellom navnet og versjonen, slik den ligger i base.yaml.',
  `    version: "${version}"`,
  '',
  'logger:',
  '  level: INFO',
].join('\n');

const loggMed = (...versjoner) => Object.fromEntries(
  versjoner.map((v) => [v, { en: `what changed in ${v}`, no: `hva som endret seg i ${v}` }]),
);

test('versjonen leses selv med kommentarer mellom navnet og versjonen', async () => {
  const { versionOf } = await modul;
  assert.strictEqual(versionOf(yamlMed('1.1')), '1.1');
});

test('enkle fnutter duger like godt', async () => {
  const { versionOf } = await modul;
  assert.strictEqual(versionOf("project:\n  version: '2.0'"), '2.0');
});

test('en yaml uten project-blokk stopper byggingen', async () => {
  const { versionOf } = await modul;
  assert.throws(() => versionOf('esphome:\n  name: uten\n'), /no project version/);
});

test('versjon med changelog slipper gjennom', async () => {
  const { check } = await modul;
  assert.strictEqual(check(yamlMed('1.1'), loggMed('1.1', '1.0')), '1.1');
});

test('glemt changelog stopper byggingen, og sier hva som finnes', async () => {
  const { check } = await modul;
  assert.throws(
    () => check(yamlMed('1.2'), loggMed('1.1', '1.0')),
    (feil) => /no entry for 1\.2/.test(feil.message) && /1\.1, 1\.0/.test(feil.message),
  );
});

test('en changelog uten engelsk tekst stopper byggingen', async () => {
  const { check } = await modul;
  assert.throws(() => check(yamlMed('1.1'), { 1.1: { no: 'bare norsk' } }), /no English text/);
});

test('de ekte filene i repoet henger sammen', async () => {
  const { check } = await modul;
  const rot = join(__dirname, '..');
  const versjon = check(
    readFileSync(join(rot, 'esphome/webinstall/base.yaml'), 'utf8'),
    JSON.parse(readFileSync(join(rot, 'webinstall/changelog.json'), 'utf8')),
  );
  assert.match(versjon, /^\d+(\.\d+){1,3}$/);
});

test('changelogen har alle språkene appen viser, i hver oppføring', async () => {
  await modul;
  const rot = join(__dirname, '..');
  const logg = JSON.parse(readFileSync(join(rot, 'webinstall/changelog.json'), 'utf8'));
  const sprak = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
  for (const [versjon, oppslag] of Object.entries(logg)) {
    const mangler = sprak.filter((s) => !oppslag[s]);
    assert.deepStrictEqual(mangler, [], `${versjon} mangler ${mangler.join(', ')}`);
  }
});
