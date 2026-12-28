'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
  FirmwareUpdater, PROJECT, chipOf, release, compare, refusal, imageOf, checkImage, notesFromJson,
  textsFromJson,
} = require('../lib/firmware-update');

// The updater sends an image to a board that cannot undo it. So most of the
// tests here are about what it REFUSES to do, not about the happy path.

// ---- Versions -----------------------------------------------------------

test('only released versions count as versions', () => {
  assert.deepEqual(release('1.2'), [1, 2]);
  assert.deepEqual(release('v1.2.3'), [1, 2, 3]);
  // A test build is ahead in ways the number does not tell.
  assert.equal(release('1.2.0-test4'), null);
  assert.equal(release(''), null);
  assert.equal(release(undefined), null);
});

test('comparison fills in missing parts with zero', () => {
  assert.equal(compare([1, 2], [1, 2, 0]), 0);
  assert.equal(compare([1, 3], [1, 2, 9]), 1);
  assert.equal(compare([1, 2], [1, 10]), -1);
});

// ---- Chips --------------------------------------------------------------

test('the chip family is recognised from the ESPHome short name', () => {
  assert.equal(chipOf('esp32-c3-devkitm-1'), 'ESP32-C3');
  assert.equal(chipOf('esp32s3box'), 'ESP32-S3');
  assert.equal(chipOf('esp32dev'), 'ESP32');
  assert.equal(chipOf('nodemcu'), null);
});

// ---- What is refused ----------------------------------------------------

test("a board without a project name is someone's own build", () => {
  // This is the owner's own board: own yaml without a project: block, with
  // web_server and a static IP that the published image does not have.
  assert.equal(refusal({ projectName: '', projectVersion: '', model: 'esp32-c3-devkitm-1' }), 'own_build');
  assert.equal(refusal({ projectName: 'someone.else', projectVersion: '1.0', model: 'esp32-c3-devkitm-1' }), 'own_build');
});

test('a test build is not updated, even with the right project name', () => {
  assert.equal(refusal({ projectName: PROJECT, projectVersion: '1.0.0-test4', model: 'esp32-c3-devkitm-1' }), 'test_build');
});

test('an unknown chip is refused', () => {
  assert.equal(refusal({ projectName: PROJECT, projectVersion: '1.0', model: 'nodemcu' }), 'chip');
});

test('the right project, a released version and a known chip pass', () => {
  assert.equal(refusal({ projectName: PROJECT, projectVersion: '1.0', model: 'esp32-c3-devkitm-1' }), null);
});

// ---- The manifest -------------------------------------------------------

const MANIFEST = {
  name: 'LINAK Bed Proxy',
  version: '1.1',
  builds: [
    { chipFamily: 'ESP32-C3', ota: { path: 'linak-bed-proxy-esp32c3.ota.bin', md5: 'a'.repeat(32) } },
    { chipFamily: 'ESP32-S3', ota: { path: 'linak-bed-proxy-esp32s3.ota.bin', md5: 'b'.repeat(32) } },
  ],
};
const MANIFEST_URL = 'https://example.test/firmware/manifest.json';

test('the image is fetched for the right chip, with the full address', () => {
  const bilde = imageOf(MANIFEST, 'ESP32-C3', MANIFEST_URL);
  assert.equal(bilde.version, '1.1');
  assert.equal(bilde.url, 'https://example.test/firmware/linak-bed-proxy-esp32c3.ota.bin');
  assert.equal(bilde.md5, 'a'.repeat(32));
});

test('a chip the manifest does not have gives NOT_PUBLISHED', () => {
  assert.throws(() => imageOf(MANIFEST, 'ESP32-C6', MANIFEST_URL), (e) => e.code === 'NOT_PUBLISHED');
});

test('an entry without a checksum is not accepted', () => {
  const uten = { version: '1.1', builds: [{ chipFamily: 'ESP32-C3', ota: { path: 'x.ota.bin' } }] };
  assert.throws(() => imageOf(uten, 'ESP32-C3', MANIFEST_URL), (e) => e.code === 'NOT_PUBLISHED');
});

test('a path that points away from the manifest is not accepted', () => {
  const rar = {
    version: '1.1',
    builds: [{ chipFamily: 'ESP32-C3', ota: { path: '../../other/place.bin', md5: 'a'.repeat(32) } }],
  };
  assert.throws(() => imageOf(rar, 'ESP32-C3', MANIFEST_URL), (e) => e.code === 'NOT_PUBLISHED');
});

// ---- The image itself ---------------------------------------------------

/** An image that looks like an ESPHome build for a given chip. */
function lagBilde(chipId, fyll = 0x00) {
  const bilde = Buffer.alloc(2048, fyll);
  bilde[0] = 0xe9;
  bilde.writeUInt16LE(chipId, 12);
  return bilde;
}
const md5av = (buffer) => crypto.createHash('md5').update(buffer).digest('hex');

test('the right image for the right chip passes', () => {
  const bilde = lagBilde(5);
  assert.doesNotThrow(() => checkImage(bilde, { md5: md5av(bilde), sha256: null }, 'ESP32-C3'));
});

test('a wrong checksum stops the image', () => {
  const bilde = lagBilde(5);
  assert.throws(() => checkImage(bilde, { md5: 'f'.repeat(32), sha256: null }, 'ESP32-C3'), (e) => e.code === 'DAMAGED');
});

test('a C3 image is never sent to an S3', () => {
  // Last line of defence: the header in the image says which chip it was built for.
  const bilde = lagBilde(5);
  assert.throws(() => checkImage(bilde, { md5: md5av(bilde), sha256: null }, 'ESP32-S3'), (e) => e.code === 'DAMAGED');
});

test('something that is not an ESP image is stopped', () => {
  const sop = Buffer.alloc(2048, 0x41);
  assert.throws(() => checkImage(sop, { md5: md5av(sop), sha256: null }, 'ESP32-C3'), (e) => e.code === 'DAMAGED');
});

// ---- The changelog ------------------------------------------------------

const LOGG = {
  '1.0': { en: 'first', no: 'første' },
  '1.1': { en: 'second', no: 'andre' },
  '1.2': { en: 'third' },
};

test("every version the page holds carries its own line, in the user's language", () => {
  // notesFromJson answers "what would I gain", and goes empty the moment the
  // board is up to date. The list of earlier versions needs a line regardless.
  const tekster = textsFromJson(LOGG, ['1.2', '1.1', '1.0'], 'no');
  assert.deepEqual(tekster, { '1.2': 'third', '1.1': 'andre', '1.0': 'f\u00f8rste' });
});

test('a version with no entry is left out rather than shown empty', () => {
  assert.deepEqual(textsFromJson(LOGG, ['9.9'], 'en'), {});
});

test('the look hands the page a line for each earlier version', async () => {
  // The board is on the newest version here, which is exactly when "what is
  // new" is empty and this is the only text there is.
  const { oppdaterer } = lagOmgivelser({
    info: { projectName: PROJECT, projectVersion: '1.1', model: 'esp32-c3-devkitm-1' },
    manifestVersjon: '1.1',
  });
  const { found } = await oppdaterer.look();
  assert.equal(found.state, 'same');
  assert.deepEqual(found.notes, []);
  assert.equal(found.texts['1.1'], 'andre');
  assert.equal(found.texts['1.0'], 'f\u00f8rste');
});

test('only what came between installed and new, newest first', () => {
  const notater = notesFromJson(LOGG, '1.0', '1.2', 'en');
  assert.deepEqual(notater.map((n) => n.version), ['1.2', '1.1']);
});

test("the text comes in the user's language, with English as the fallback", () => {
  assert.equal(notesFromJson(LOGG, '1.0', '1.1', 'no')[0].text, 'andre');
  // 1.2 only exists in English.
  assert.equal(notesFromJson(LOGG, '1.1', '1.2', 'no')[0].text, 'third');
  // Homey says "nb" for Norwegian in some places.
  assert.equal(notesFromJson(LOGG, '1.0', '1.1', 'nb')[0].text, 'andre');
});

// ---- The whole flow -----------------------------------------------------

/** A board and a website that answer the way the test wants. */
function lagOmgivelser({
  info = { projectName: PROJECT, projectVersion: '1.0', model: 'esp32-c3-devkitm-1' },
  etterOmstart = null,
  manifestVersjon = '1.1',
  bildeChip = 5,
  ready = () => {},
  // null means "this board has no automation"; an object is the stored choice.
  autoLagret = null,
  time = 3,
  now = Date.now,
  send: sendOverstyrt = null,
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
  const versjoner = [manifestVersjon, '1.0'].filter((v, i, a) => a.indexOf(v) === i);
  const fetch = async (url) => {
    if (url.endsWith('versions.json')) return Buffer.from(JSON.stringify({ versions: versjoner }));
    // Every older version sits in its own folder, with its own manifest.
    const eldre = /\/firmware\/([\d.]+)\/manifest\.json$/.exec(url);
    if (eldre) {
      if (!versjoner.includes(eldre[1])) throw Object.assign(new Error('404'), { code: 'NOT_PUBLISHED' });
      return Buffer.from(JSON.stringify({ ...manifest, version: eldre[1] }));
    }
    if (url.endsWith('manifest.json')) return Buffer.from(JSON.stringify(manifest));
    if (url.endsWith('changelog.json')) return Buffer.from(JSON.stringify(LOGG));
    if (url.endsWith('.bin')) return bilde;
    throw Object.assign(new Error('404'), { code: 'NOT_PUBLISHED' });
  };
  const send = sendOverstyrt || (async ({ image }) => { sendt.push(image); });
  const lager = { verdi: autoLagret };
  const varsler = [];
  board.notify = async (slag, versjon) => { varsler.push(slag + ' ' + versjon); };
  if (autoLagret !== null) {
    board.auto = {
      read: () => lager.verdi,
      write: (verdi) => { lager.verdi = verdi; },
      hour: () => time,
    };
  }
  return {
    board, fetch, send, sendt, bilde, lager, versjoner, varsler,
    oppdaterer: new FirmwareUpdater({
      board, fetch, send, now,
    }),
  };
}

test('a newer version on the site is called an update', async () => {
  const { oppdaterer } = lagOmgivelser();
  const status = await oppdaterer.look();
  assert.equal(status.found.state, 'newer');
  assert.equal(status.found.installed, '1.0');
  assert.equal(status.found.latest, '1.1');
  assert.equal(status.found.chip, 'ESP32-C3');
  assert.deepEqual(status.found.notes.map((n) => n.text), ['andre']);
});

test('the same version is no update', async () => {
  const { oppdaterer } = lagOmgivelser({ manifestVersjon: '1.0' });
  assert.equal((await oppdaterer.look()).found.state, 'same');
});

test('a board ahead of the site is never called an update', async () => {
  const { oppdaterer } = lagOmgivelser({
    info: { projectName: PROJECT, projectVersion: '1.2', model: 'esp32-c3-devkitm-1' },
  });
  assert.equal((await oppdaterer.look()).found.state, 'ahead');
});

test('an own build never asks the website', async () => {
  let spurt = 0;
  const { board } = lagOmgivelser();
  const oppdaterer = new FirmwareUpdater({
    board: { ...board, info: async () => ({ projectName: '', projectVersion: '', model: 'esp32-c3-devkitm-1' }) },
    fetch: async () => { spurt += 1; return Buffer.from('{}'); },
    send: async () => {},
  });
  const status = await oppdaterer.look();
  assert.equal(status.found.state, 'own_build');
  assert.equal(spurt, 0, 'no reason to fetch a manifest for a board we leave alone anyway');
});

test('a board that does not answer gives OFFLINE', async () => {
  const { board } = lagOmgivelser();
  const oppdaterer = new FirmwareUpdater({
    board: { ...board, info: async () => { throw new Error('no response'); } },
    fetch: async () => Buffer.from('{}'),
    send: async () => {},
  });
  await assert.rejects(() => oppdaterer.look(), (e) => e.code === 'OFFLINE');
});

test('nothing is installed before anyone has checked', async () => {
  const { oppdaterer } = lagOmgivelser();
  await assert.rejects(() => oppdaterer.install(), (e) => e.code === 'NOT_LOOKED');
});

test('nothing is installed when there is nothing newer', async () => {
  const { oppdaterer } = lagOmgivelser({ manifestVersjon: '1.0' });
  await oppdaterer.look();
  await assert.rejects(() => oppdaterer.install(), (e) => e.code === 'NOT_NEWER');
});

test('a moving bed stops the update', async () => {
  const { oppdaterer, sendt } = lagOmgivelser({
    ready: () => { throw Object.assign(new Error('a bed is moving'), { code: 'BUSY' }); },
  });
  await oppdaterer.look();
  oppdaterer.install();
  await new Promise((r) => setImmediate(r));
  assert.equal(oppdaterer.status().job.phase, 'failed');
  assert.equal(oppdaterer.status().job.code, 'BUSY');
  assert.equal(sendt.length, 0, 'the board must not have received a single byte');
});

test('the happy path ends in done, with the image sent once', async () => {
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

test('a board that comes back on the old version is not updated', async () => {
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

test('a damaged image is never passed on', async () => {
  // The manifest promises C3, but the file is built for S3.
  const omgivelser = lagOmgivelser({ bildeChip: 9 });
  await omgivelser.oppdaterer.look();
  omgivelser.oppdaterer.install();
  while (omgivelser.oppdaterer.busy) await new Promise((r) => setTimeout(r, 5));
  assert.equal(omgivelser.oppdaterer.status().job.code, 'DAMAGED');
  assert.equal(omgivelser.sendt.length, 0);
});

// ---- Older versions -----------------------------------------------------

test('the versions the site holds come out of the check', async () => {
  const { oppdaterer } = lagOmgivelser();
  const status = await oppdaterer.look();
  assert.deepEqual(status.found.versions, ['1.1', '1.0']);
});

test('a board can be put back to an older version deliberately', async () => {
  const { oppdaterer, sendt, board } = lagOmgivelser({
    info: { projectName: PROJECT, projectVersion: '1.1', model: 'esp32-c3-devkitm-1' },
  });
  board.back = async () => ({ projectName: PROJECT, projectVersion: '1.0', model: 'esp32-c3-devkitm-1' });
  await oppdaterer.look();
  const status = await oppdaterer.install('1.0');
  assert.equal(status.job.version, '1.0');
  await oppdaterer._running;
  assert.equal(oppdaterer.status().job.phase, 'done');
  assert.equal(sendt.length, 1);
});

test('a version the site does not hold is refused', async () => {
  const { oppdaterer } = lagOmgivelser();
  await oppdaterer.look();
  await assert.rejects(() => oppdaterer.install('9.9'), (e) => e.code === 'NOT_PUBLISHED');
});

test('the same version can be installed again', async () => {
  // An interrupted image looks like the right version from outside. Then a reinstall
  // is the whole point, so it must not be rejected.
  const { oppdaterer, sendt } = lagOmgivelser();
  await oppdaterer.look();
  await oppdaterer.install('1.0');
  await oppdaterer._running;
  assert.equal(sendt.length, 1, 'the image must have gone to the board');
});

test('a reinstall of the same version does not touch the automation', async () => {
  // Only going back should turn it off: putting the same version in again is
  // not at odds with newer ones being fetched when they arrive.
  const { oppdaterer, lager } = lagOmgivelser({ autoLagret: { on: true, hour: null, failed: null } });
  await oppdaterer.look();
  await oppdaterer.install('1.0');
  await oppdaterer._running;
  assert.equal(lager.verdi.on, true);
});

test('an own build cannot be put back either', async () => {
  const { board, fetch, send } = lagOmgivelser();
  const oppdaterer = new FirmwareUpdater({
    board: { ...board, info: async () => ({ projectName: '', projectVersion: '', model: 'esp32-c3-devkitm-1' }) },
    fetch,
    send,
  });
  await oppdaterer.look();
  await assert.rejects(() => oppdaterer.install('1.0'), (e) => e.code === 'NOT_LOOKED');
});

// ---- Automatic update ---------------------------------------------------

test('without automation status answers null, and tick does nothing', async () => {
  const { oppdaterer } = lagOmgivelser();
  assert.equal(oppdaterer.status().auto, null);
  await oppdaterer.tick();
  assert.equal(oppdaterer.status().job, null);
});

test('automation that is off never installs anything', async () => {
  const { oppdaterer, sendt } = lagOmgivelser({ autoLagret: { on: false, hour: null, failed: null } });
  await oppdaterer.tick();
  assert.equal(sendt.length, 0, 'off is off, whatever the site offers');
});

test('a board without a notify hook leaves the site alone when automation is off', async () => {
  let spurt = 0;
  const { board, send } = lagOmgivelser({ autoLagret: { on: false, hour: null, failed: null } });
  delete board.notify;
  const oppdaterer = new FirmwareUpdater({
    board,
    fetch: async () => { spurt += 1; return Buffer.from('{}'); },
    send,
  });
  await oppdaterer.tick();
  assert.equal(spurt, 0, 'nobody to tell, no reason to ask');
});

test('the wrong hour is no hour', async () => {
  let spurt = 0;
  const { board, send } = lagOmgivelser({ autoLagret: { on: true, hour: 4 }, time: 3 });
  const oppdaterer = new FirmwareUpdater({
    board,
    fetch: async () => { spurt += 1; return Buffer.from('{}'); },
    send,
  });
  await oppdaterer.tick();
  assert.equal(spurt, 0);
});

test('right hour, newer version: the board updates by itself', async () => {
  const { oppdaterer, sendt, lager } = lagOmgivelser({ autoLagret: { on: true, hour: 3 }, time: 3 });
  await oppdaterer.tick();
  assert.equal(sendt.length, 1);
  assert.equal(oppdaterer.status().job.phase, 'done');
  assert.equal(lager.verdi.failed, null);
});

test('without a chosen hour any hour will do', async () => {
  const { oppdaterer, sendt } = lagOmgivelser({ autoLagret: { on: true, hour: null }, time: 17 });
  await oppdaterer.tick();
  assert.equal(sendt.length, 1);
});

test('a real error is counted, and after three attempts the version is left alone', async () => {
  const omgivelser = lagOmgivelser({
    autoLagret: { on: true, hour: null },
    send: async () => { throw Object.assign(new Error('refused'), { code: 'OTA_REFUSED' }); },
  });
  const { oppdaterer, lager } = omgivelser;
  for (let i = 1; i <= 3; i += 1) {
    oppdaterer._autoLookedAt = null;
    await oppdaterer.tick();
    assert.equal(lager.verdi.failed.count, i);
  }
  // Fourth round: now it should leave it be.
  oppdaterer._autoLookedAt = null;
  await oppdaterer.tick();
  assert.equal(lager.verdi.failed.count, 3);
});

test('a transient error does not use up an attempt', async () => {
  const { oppdaterer, lager } = lagOmgivelser({
    autoLagret: { on: true, hour: null, failed: null },
    send: async () => { throw Object.assign(new Error('no response'), { code: 'OTA_CONNECT' }); },
  });
  await oppdaterer.tick();
  assert.equal(lager.verdi.failed, null);
});

test('the automation checks the site at most once an hour', async () => {
  let klokke = 1000;
  const omgivelser = lagOmgivelser({
    autoLagret: { on: true, hour: null },
    now: () => klokke,
    send: async () => { throw Object.assign(new Error('no response'), { code: 'OTA_CONNECT' }); },
  });
  const { oppdaterer } = omgivelser;
  await oppdaterer.tick();
  const forste = oppdaterer._autoLookedAt;
  klokke += 60 * 1000;
  await oppdaterer.tick();
  assert.equal(oppdaterer._autoLookedAt, forste, 'one minute later is too early');
  klokke += 60 * 60 * 1000;
  await oppdaterer.tick();
  assert.notEqual(oppdaterer._autoLookedAt, forste);
});

test('a choice that is saved resets the counter', () => {
  const { oppdaterer, lager } = lagOmgivelser({ autoLagret: { on: true, hour: null, failed: { version: '1.1', count: 2 } } });
  oppdaterer.setAuto({ on: true, hour: 4 });
  assert.deepEqual(lager.verdi, { on: true, hour: 4, failed: null, told: null });
});

test('an impossible hour becomes "any time"', () => {
  const { oppdaterer, lager } = lagOmgivelser({ autoLagret: { on: false, hour: null } });
  oppdaterer.setAuto({ on: true, hour: 24 });
  assert.equal(lager.verdi.hour, null);
  oppdaterer.setAuto({ on: true, hour: -1 });
  assert.equal(lager.verdi.hour, null);
  oppdaterer.setAuto({ on: true, hour: 23 });
  assert.equal(lager.verdi.hour, 23);
});

test('automation cannot be turned on for a board that does not have it', () => {
  const { oppdaterer } = lagOmgivelser();
  assert.throws(() => oppdaterer.setAuto({ on: true }), (e) => e.code === 'NO_AUTO');
});

test('a downgrade turns automation off, otherwise the newer one is back within the hour', async () => {
  const { oppdaterer, lager, board } = lagOmgivelser({
    info: { projectName: PROJECT, projectVersion: '1.1', model: 'esp32-c3-devkitm-1' },
    autoLagret: { on: true, hour: null, failed: null },
  });
  board.back = async () => ({ projectName: PROJECT, projectVersion: '1.0', model: 'esp32-c3-devkitm-1' });
  await oppdaterer.look();
  await oppdaterer.install('1.0');
  await oppdaterer._running;
  assert.equal(lager.verdi.on, false);
});

test('an ordinary update does not touch the automation', async () => {
  const { oppdaterer, lager } = lagOmgivelser({ autoLagret: { on: true, hour: null, failed: null } });
  await oppdaterer.look();
  await oppdaterer.install();
  await oppdaterer._running;
  assert.equal(lager.verdi.on, true);
});

test('an update that happens by itself reports it afterwards', async () => {
  const { oppdaterer, varsler } = lagOmgivelser({ autoLagret: { on: true, hour: null, failed: null } });
  await oppdaterer.tick();
  assert.deepEqual(varsler, ['installed 1.1']);
});

test('with automation off, a newer version is announced instead', async () => {
  const { oppdaterer, varsler, sendt, lager } = lagOmgivelser({ autoLagret: { on: false, hour: null, failed: null } });
  await oppdaterer.tick();
  assert.deepEqual(varsler, ['news 1.1'], 'the user should learn that there is something new');
  assert.equal(sendt.length, 0, 'but nothing should be installed');
  assert.equal(lager.verdi.told, '1.1');
});

test('that message comes only once per version', async () => {
  let klokke = 1000;
  const { oppdaterer, varsler } = lagOmgivelser({
    autoLagret: { on: false, hour: null, failed: null },
    now: () => klokke,
  });
  await oppdaterer.tick();
  klokke += 25 * 60 * 60 * 1000;
  await oppdaterer.tick();
  assert.equal(varsler.length, 1);
});

test('and at most once a day, even if something new should appear', async () => {
  let klokke = 1000;
  let spurt = 0;
  const { board, send } = lagOmgivelser({ autoLagret: { on: false, hour: null, failed: null } });
  const oppdaterer = new FirmwareUpdater({
    board,
    fetch: async () => { spurt += 1; throw Object.assign(new Error('down'), { code: 'DOWNLOAD' }); },
    send,
    now: () => klokke,
  });
  await oppdaterer.tick();
  const etterForste = spurt;
  klokke += 60 * 60 * 1000;
  await oppdaterer.tick();
  assert.equal(spurt, etterForste, 'one hour later is too early for a new round');
});
