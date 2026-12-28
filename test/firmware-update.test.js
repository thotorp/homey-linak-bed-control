'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
  FirmwareUpdater, PROJECT, chipOf, release, compare, refusal, imageOf, checkImage, notesFromJson,
} = require('../lib/firmware-update');

// Oppdatereren sender et bilde til et kort som ikke kan angre. Derfor handler
// de fleste testene her om hva den NEKTER å gjøre, ikke om den glade stien.

// ---- Versjoner ----------------------------------------------------------

test('bare utgitte versjoner teller som versjoner', () => {
  assert.deepEqual(release('1.2'), [1, 2]);
  assert.deepEqual(release('v1.2.3'), [1, 2, 3]);
  // Et testbygg ligger foran på måter tallet ikke forteller.
  assert.equal(release('1.2.0-test4'), null);
  assert.equal(release(''), null);
  assert.equal(release(undefined), null);
});

test('sammenligning fyller ut manglende ledd med null', () => {
  assert.equal(compare([1, 2], [1, 2, 0]), 0);
  assert.equal(compare([1, 3], [1, 2, 9]), 1);
  assert.equal(compare([1, 2], [1, 10]), -1);
});

// ---- Brikker ------------------------------------------------------------

test('brikkefamilien kjennes igjen på ESPHome-kortnavnet', () => {
  assert.equal(chipOf('esp32-c3-devkitm-1'), 'ESP32-C3');
  assert.equal(chipOf('esp32s3box'), 'ESP32-S3');
  assert.equal(chipOf('esp32dev'), 'ESP32');
  assert.equal(chipOf('nodemcu'), null);
});

// ---- Hva som nektes -----------------------------------------------------

test('et kort uten prosjektnavn er noens eget bygg', () => {
  // Dette er Thomas sitt eget kort: egen yaml uten project:-blokk, med
  // web_server og fast IP som det publiserte bildet ikke har.
  assert.equal(refusal({ projectName: '', projectVersion: '', model: 'esp32-c3-devkitm-1' }), 'own_build');
  assert.equal(refusal({ projectName: 'noen.andre', projectVersion: '1.0', model: 'esp32-c3-devkitm-1' }), 'own_build');
});

test('et testbygg oppdateres ikke, selv med riktig prosjektnavn', () => {
  assert.equal(refusal({ projectName: PROJECT, projectVersion: '1.0.0-test4', model: 'esp32-c3-devkitm-1' }), 'test_build');
});

test('en ukjent brikke nektes', () => {
  assert.equal(refusal({ projectName: PROJECT, projectVersion: '1.0', model: 'nodemcu' }), 'chip');
});

test('riktig prosjekt, utgitt versjon og kjent brikke slipper gjennom', () => {
  assert.equal(refusal({ projectName: PROJECT, projectVersion: '1.0', model: 'esp32-c3-devkitm-1' }), null);
});

// ---- Manifestet ---------------------------------------------------------

const MANIFEST = {
  name: 'LINAK Bed Proxy',
  version: '1.1',
  builds: [
    { chipFamily: 'ESP32-C3', ota: { path: 'linak-bed-proxy-esp32c3.ota.bin', md5: 'a'.repeat(32) } },
    { chipFamily: 'ESP32-S3', ota: { path: 'linak-bed-proxy-esp32s3.ota.bin', md5: 'b'.repeat(32) } },
  ],
};
const MANIFEST_URL = 'https://example.test/firmware/manifest.json';

test('bildet hentes for riktig brikke, med full adresse', () => {
  const bilde = imageOf(MANIFEST, 'ESP32-C3', MANIFEST_URL);
  assert.equal(bilde.version, '1.1');
  assert.equal(bilde.url, 'https://example.test/firmware/linak-bed-proxy-esp32c3.ota.bin');
  assert.equal(bilde.md5, 'a'.repeat(32));
});

test('en brikke manifestet ikke har gir NOT_PUBLISHED', () => {
  assert.throws(() => imageOf(MANIFEST, 'ESP32-C6', MANIFEST_URL), (e) => e.code === 'NOT_PUBLISHED');
});

test('en oppføring uten sjekksum godtas ikke', () => {
  const uten = { version: '1.1', builds: [{ chipFamily: 'ESP32-C3', ota: { path: 'x.ota.bin' } }] };
  assert.throws(() => imageOf(uten, 'ESP32-C3', MANIFEST_URL), (e) => e.code === 'NOT_PUBLISHED');
});

test('en sti som peker vekk fra manifestet godtas ikke', () => {
  const rar = {
    version: '1.1',
    builds: [{ chipFamily: 'ESP32-C3', ota: { path: '../../annet/sted.bin', md5: 'a'.repeat(32) } }],
  };
  assert.throws(() => imageOf(rar, 'ESP32-C3', MANIFEST_URL), (e) => e.code === 'NOT_PUBLISHED');
});

// ---- Bildet selv --------------------------------------------------------

/** Et bilde som ser ut som ESPHome-bygg for en gitt brikke. */
function lagBilde(chipId, fyll = 0x00) {
  const bilde = Buffer.alloc(2048, fyll);
  bilde[0] = 0xe9;
  bilde.writeUInt16LE(chipId, 12);
  return bilde;
}
const md5av = (buffer) => crypto.createHash('md5').update(buffer).digest('hex');

test('riktig bilde for riktig brikke slipper gjennom', () => {
  const bilde = lagBilde(5);
  assert.doesNotThrow(() => checkImage(bilde, { md5: md5av(bilde), sha256: null }, 'ESP32-C3'));
});

test('feil sjekksum stopper bildet', () => {
  const bilde = lagBilde(5);
  assert.throws(() => checkImage(bilde, { md5: 'f'.repeat(32), sha256: null }, 'ESP32-C3'), (e) => e.code === 'DAMAGED');
});

test('et C3-bilde sendes aldri til en S3', () => {
  // Siste skanse: hodet i bildet sier hvilken brikke det er bygget for.
  const bilde = lagBilde(5);
  assert.throws(() => checkImage(bilde, { md5: md5av(bilde), sha256: null }, 'ESP32-S3'), (e) => e.code === 'DAMAGED');
});

test('noe som ikke er et ESP-bilde stoppes', () => {
  const sop = Buffer.alloc(2048, 0x41);
  assert.throws(() => checkImage(sop, { md5: md5av(sop), sha256: null }, 'ESP32-C3'), (e) => e.code === 'DAMAGED');
});

// ---- Endringsloggen -----------------------------------------------------

const LOGG = {
  '1.0': { en: 'first', no: 'første' },
  '1.1': { en: 'second', no: 'andre' },
  '1.2': { en: 'third' },
};

test('bare det som kom mellom installert og ny, nyeste først', () => {
  const notater = notesFromJson(LOGG, '1.0', '1.2', 'en');
  assert.deepEqual(notater.map((n) => n.version), ['1.2', '1.1']);
});

test('teksten kommer på brukerens språk, med engelsk som reserve', () => {
  assert.equal(notesFromJson(LOGG, '1.0', '1.1', 'no')[0].text, 'andre');
  // 1.2 finnes bare på engelsk.
  assert.equal(notesFromJson(LOGG, '1.1', '1.2', 'no')[0].text, 'third');
  // Homey sier «nb» for norsk noen steder.
  assert.equal(notesFromJson(LOGG, '1.0', '1.1', 'nb')[0].text, 'andre');
});

// ---- Hele forløpet ------------------------------------------------------

/** Et kort og en nettside som svarer slik testen vil. */
function lagOmgivelser({
  info = { projectName: PROJECT, projectVersion: '1.0', model: 'esp32-c3-devkitm-1' },
  etterOmstart = null,
  manifestVersjon = '1.1',
  bildeChip = 5,
  ready = () => {},
} = {}) {
  const bilde = lagBilde(bildeChip);
  const manifest = {
    version: manifestVersjon,
    builds: [{ chipFamily: 'ESP32-C3', ota: { path: 'proxy-c3.ota.bin', md5: md5av(bilde) } }],
  };
  const sendt = [];
  const board = {
    host: () => '192.168.10.14',
    info: async () => info,
    ready,
    hold: async () => {},
    back: async () => etterOmstart || { ...info, projectVersion: manifestVersjon },
    language: () => 'no',
  };
  const fetch = async (url) => {
    if (url.endsWith('manifest.json')) return Buffer.from(JSON.stringify(manifest));
    if (url.endsWith('changelog.json')) return Buffer.from(JSON.stringify(LOGG));
    if (url.endsWith('.bin')) return bilde;
    throw Object.assign(new Error('404'), { code: 'NOT_PUBLISHED' });
  };
  const send = async ({ image }) => { sendt.push(image); };
  return {
    board, fetch, send, sendt, bilde,
    oppdaterer: new FirmwareUpdater({ board, fetch, send }),
  };
}

test('en nyere versjon på siden kalles en oppdatering', async () => {
  const { oppdaterer } = lagOmgivelser();
  const status = await oppdaterer.look();
  assert.equal(status.found.state, 'newer');
  assert.equal(status.found.installed, '1.0');
  assert.equal(status.found.latest, '1.1');
  assert.equal(status.found.chip, 'ESP32-C3');
  assert.deepEqual(status.found.notes.map((n) => n.text), ['andre']);
});

test('samme versjon er ingen oppdatering', async () => {
  const { oppdaterer } = lagOmgivelser({ manifestVersjon: '1.0' });
  assert.equal((await oppdaterer.look()).found.state, 'same');
});

test('et kort foran siden kalles aldri en oppdatering', async () => {
  const { oppdaterer } = lagOmgivelser({
    info: { projectName: PROJECT, projectVersion: '1.2', model: 'esp32-c3-devkitm-1' },
  });
  assert.equal((await oppdaterer.look()).found.state, 'ahead');
});

test('eget bygg spør aldri nettsiden', async () => {
  let spurt = 0;
  const { board } = lagOmgivelser();
  const oppdaterer = new FirmwareUpdater({
    board: { ...board, info: async () => ({ projectName: '', projectVersion: '', model: 'esp32-c3-devkitm-1' }) },
    fetch: async () => { spurt += 1; return Buffer.from('{}'); },
    send: async () => {},
  });
  const status = await oppdaterer.look();
  assert.equal(status.found.state, 'own_build');
  assert.equal(spurt, 0, 'ingen grunn til å hente et manifest for et kort vi uansett lar stå');
});

test('et kort som ikke svarer gir OFFLINE', async () => {
  const { board } = lagOmgivelser();
  const oppdaterer = new FirmwareUpdater({
    board: { ...board, info: async () => { throw new Error('ingen svar'); } },
    fetch: async () => Buffer.from('{}'),
    send: async () => {},
  });
  await assert.rejects(() => oppdaterer.look(), (e) => e.code === 'OFFLINE');
});

test('ingenting installeres før noen har sett etter', () => {
  const { oppdaterer } = lagOmgivelser();
  assert.throws(() => oppdaterer.install(), (e) => e.code === 'NOT_LOOKED');
});

test('ingenting installeres når det ikke finnes noe nyere', async () => {
  const { oppdaterer } = lagOmgivelser({ manifestVersjon: '1.0' });
  await oppdaterer.look();
  assert.throws(() => oppdaterer.install(), (e) => e.code === 'NOT_NEWER');
});

test('en seng i bevegelse stopper oppdateringen', async () => {
  const { oppdaterer, sendt } = lagOmgivelser({
    ready: () => { throw Object.assign(new Error('a bed is moving'), { code: 'BUSY' }); },
  });
  await oppdaterer.look();
  oppdaterer.install();
  await new Promise((r) => setImmediate(r));
  assert.equal(oppdaterer.status().job.phase, 'failed');
  assert.equal(oppdaterer.status().job.code, 'BUSY');
  assert.equal(sendt.length, 0, 'kortet skal ikke ha fått en byte');
});

test('den glade stien ender på done, med bildet sendt én gang', async () => {
  const omgivelser = lagOmgivelser();
  await omgivelser.oppdaterer.look();
  omgivelser.oppdaterer.install();
  while (omgivelser.oppdaterer.busy) await new Promise((r) => setTimeout(r, 5));
  const { job } = omgivelser.oppdaterer.status();
  assert.equal(job.phase, 'done');
  assert.equal(job.percent, 1);
  assert.equal(job.version, '1.1');
  assert.equal(omgivelser.sendt.length, 1);
  assert.deepEqual(omgivelser.sendt[0], omgivelser.bilde);
});

test('et kort som kommer tilbake på gammel versjon er ikke oppdatert', async () => {
  const omgivelser = lagOmgivelser({
    etterOmstart: { projectName: PROJECT, projectVersion: '1.0', model: 'esp32-c3-devkitm-1' },
  });
  await omgivelser.oppdaterer.look();
  omgivelser.oppdaterer.install();
  while (omgivelser.oppdaterer.busy) await new Promise((r) => setTimeout(r, 5));
  const { job } = omgivelser.oppdaterer.status();
  assert.equal(job.phase, 'failed');
  assert.equal(job.code, 'NOT_UPDATED');
});

test('et ødelagt bilde sendes aldri videre', async () => {
  // Manifestet lover C3, men filen er bygget for S3.
  const omgivelser = lagOmgivelser({ bildeChip: 9 });
  await omgivelser.oppdaterer.look();
  omgivelser.oppdaterer.install();
  while (omgivelser.oppdaterer.busy) await new Promise((r) => setTimeout(r, 5));
  assert.equal(omgivelser.oppdaterer.status().job.code, 'DAMAGED');
  assert.equal(omgivelser.sendt.length, 0);
});
