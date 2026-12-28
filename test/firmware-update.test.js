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
  // null betyr «dette kortet har ingen automatikk»; et objekt er det lagrede valget.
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
    // Hver eldre versjon ligger i sin egen mappe, med sitt eget manifest.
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

test('ingenting installeres før noen har sett etter', async () => {
  const { oppdaterer } = lagOmgivelser();
  await assert.rejects(() => oppdaterer.install(), (e) => e.code === 'NOT_LOOKED');
});

test('ingenting installeres når det ikke finnes noe nyere', async () => {
  const { oppdaterer } = lagOmgivelser({ manifestVersjon: '1.0' });
  await oppdaterer.look();
  await assert.rejects(() => oppdaterer.install(), (e) => e.code === 'NOT_NEWER');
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

// ---- Eldre versjoner ----------------------------------------------------

test('versjonene siden holder blir med ut av søket', async () => {
  const { oppdaterer } = lagOmgivelser();
  const status = await oppdaterer.look();
  assert.deepEqual(status.found.versions, ['1.1', '1.0']);
});

test('et kort kan settes tilbake til en eldre versjon med vitende vilje', async () => {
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

test('en versjon siden ikke holder nektes', async () => {
  const { oppdaterer } = lagOmgivelser();
  await oppdaterer.look();
  await assert.rejects(() => oppdaterer.install('9.9'), (e) => e.code === 'NOT_PUBLISHED');
});

test('samme versjon kan installeres på nytt', async () => {
  // Et avbrutt bilde ser ut som riktig versjon utenfra. Da er ominstallering
  // hele poenget, så den skal ikke avvises.
  const { oppdaterer, sendt } = lagOmgivelser();
  await oppdaterer.look();
  await oppdaterer.install('1.0');
  await oppdaterer._running;
  assert.equal(sendt.length, 1, 'bildet skal ha gått til kortet');
});

test('en ominstallering av samme versjon rører ikke automatikken', async () => {
  // Bare tilbakeveien skal slå den av: å legge samme versjon inn igjen er
  // ikke i strid med at nyere skal hentes når de kommer.
  const { oppdaterer, lager } = lagOmgivelser({ autoLagret: { on: true, hour: null, failed: null } });
  await oppdaterer.look();
  await oppdaterer.install('1.0');
  await oppdaterer._running;
  assert.equal(lager.verdi.on, true);
});

test('et eget bygg kan heller ikke settes tilbake', async () => {
  const { board, fetch, send } = lagOmgivelser();
  const oppdaterer = new FirmwareUpdater({
    board: { ...board, info: async () => ({ projectName: '', projectVersion: '', model: 'esp32-c3-devkitm-1' }) },
    fetch,
    send,
  });
  await oppdaterer.look();
  await assert.rejects(() => oppdaterer.install('1.0'), (e) => e.code === 'NOT_LOOKED');
});

// ---- Automatisk oppdatering ---------------------------------------------

test('uten automatikk svarer status null, og tick gjør ingenting', async () => {
  const { oppdaterer } = lagOmgivelser();
  assert.equal(oppdaterer.status().auto, null);
  await oppdaterer.tick();
  assert.equal(oppdaterer.status().job, null);
});

test('automatikk som står av installerer aldri noe', async () => {
  const { oppdaterer, sendt } = lagOmgivelser({ autoLagret: { on: false, hour: null, failed: null } });
  await oppdaterer.tick();
  assert.equal(sendt.length, 0, 'av er av, uansett hva siden tilbyr');
});

test('et kort uten varselkrok lar siden være i fred når automatikken står av', async () => {
  let spurt = 0;
  const { board, send } = lagOmgivelser({ autoLagret: { on: false, hour: null, failed: null } });
  delete board.notify;
  const oppdaterer = new FirmwareUpdater({
    board,
    fetch: async () => { spurt += 1; return Buffer.from('{}'); },
    send,
  });
  await oppdaterer.tick();
  assert.equal(spurt, 0, 'ingen å si det til, ingen grunn til å spørre');
});

test('feil time er ingen time', async () => {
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

test('riktig time, nyere versjon: kortet oppdateres av seg selv', async () => {
  const { oppdaterer, sendt, lager } = lagOmgivelser({ autoLagret: { on: true, hour: 3 }, time: 3 });
  await oppdaterer.tick();
  assert.equal(sendt.length, 1);
  assert.equal(oppdaterer.status().job.phase, 'done');
  assert.equal(lager.verdi.failed, null);
});

test('uten valgt time duger hver time', async () => {
  const { oppdaterer, sendt } = lagOmgivelser({ autoLagret: { on: true, hour: null }, time: 17 });
  await oppdaterer.tick();
  assert.equal(sendt.length, 1);
});

test('en ekte feil telles, og etter tre forsøk får versjonen ligge', async () => {
  const omgivelser = lagOmgivelser({
    autoLagret: { on: true, hour: null },
    send: async () => { throw Object.assign(new Error('nektet'), { code: 'OTA_REFUSED' }); },
  });
  const { oppdaterer, lager } = omgivelser;
  for (let i = 1; i <= 3; i += 1) {
    oppdaterer._autoLookedAt = null;
    await oppdaterer.tick();
    assert.equal(lager.verdi.failed.count, i);
  }
  // Fjerde runde: nå skal den la være.
  oppdaterer._autoLookedAt = null;
  await oppdaterer.tick();
  assert.equal(lager.verdi.failed.count, 3);
});

test('en forbigående feil brenner ikke av et forsøk', async () => {
  const { oppdaterer, lager } = lagOmgivelser({
    autoLagret: { on: true, hour: null, failed: null },
    send: async () => { throw Object.assign(new Error('ingen svar'), { code: 'OTA_CONNECT' }); },
  });
  await oppdaterer.tick();
  assert.equal(lager.verdi.failed, null);
});

test('automatikken ser på siden høyst én gang i timen', async () => {
  let klokke = 1000;
  const omgivelser = lagOmgivelser({
    autoLagret: { on: true, hour: null },
    now: () => klokke,
    send: async () => { throw Object.assign(new Error('ingen svar'), { code: 'OTA_CONNECT' }); },
  });
  const { oppdaterer } = omgivelser;
  await oppdaterer.tick();
  const forste = oppdaterer._autoLookedAt;
  klokke += 60 * 1000;
  await oppdaterer.tick();
  assert.equal(oppdaterer._autoLookedAt, forste, 'et minutt senere er for tidlig');
  klokke += 60 * 60 * 1000;
  await oppdaterer.tick();
  assert.notEqual(oppdaterer._autoLookedAt, forste);
});

test('et valg som lagres nullstiller telleren', () => {
  const { oppdaterer, lager } = lagOmgivelser({ autoLagret: { on: true, hour: null, failed: { version: '1.1', count: 2 } } });
  oppdaterer.setAuto({ on: true, hour: 4 });
  assert.deepEqual(lager.verdi, { on: true, hour: 4, failed: null, told: null });
});

test('en umulig time blir til «når som helst»', () => {
  const { oppdaterer, lager } = lagOmgivelser({ autoLagret: { on: false, hour: null } });
  oppdaterer.setAuto({ on: true, hour: 24 });
  assert.equal(lager.verdi.hour, null);
  oppdaterer.setAuto({ on: true, hour: -1 });
  assert.equal(lager.verdi.hour, null);
  oppdaterer.setAuto({ on: true, hour: 23 });
  assert.equal(lager.verdi.hour, 23);
});

test('automatikken kan ikke slås på for et kort som ikke har den', () => {
  const { oppdaterer } = lagOmgivelser();
  assert.throws(() => oppdaterer.setAuto({ on: true }), (e) => e.code === 'NO_AUTO');
});

test('en tilbakegang slår automatikken av, ellers er den nyere inne igjen innen timen', async () => {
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

test('en vanlig oppdatering rører ikke automatikken', async () => {
  const { oppdaterer, lager } = lagOmgivelser({ autoLagret: { on: true, hour: null, failed: null } });
  await oppdaterer.look();
  await oppdaterer.install();
  await oppdaterer._running;
  assert.equal(lager.verdi.on, true);
});

test('en oppdatering som skjer av seg selv sier fra etterpå', async () => {
  const { oppdaterer, varsler } = lagOmgivelser({ autoLagret: { on: true, hour: null, failed: null } });
  await oppdaterer.tick();
  assert.deepEqual(varsler, ['installed 1.1']);
});

test('står automatikken av, sies det fra om en nyere versjon i stedet', async () => {
  const { oppdaterer, varsler, sendt, lager } = lagOmgivelser({ autoLagret: { on: false, hour: null, failed: null } });
  await oppdaterer.tick();
  assert.deepEqual(varsler, ['news 1.1'], 'brukeren skal få vite at det finnes noe nytt');
  assert.equal(sendt.length, 0, 'men ingenting skal installeres');
  assert.equal(lager.verdi.told, '1.1');
});

test('den beskjeden kommer bare én gang per versjon', async () => {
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

test('og høyst én gang i døgnet, selv om noe nytt skulle komme', async () => {
  let klokke = 1000;
  let spurt = 0;
  const { board, send } = lagOmgivelser({ autoLagret: { on: false, hour: null, failed: null } });
  const oppdaterer = new FirmwareUpdater({
    board,
    fetch: async () => { spurt += 1; throw Object.assign(new Error('nede'), { code: 'DOWNLOAD' }); },
    send,
    now: () => klokke,
  });
  await oppdaterer.tick();
  const etterForste = spurt;
  klokke += 60 * 60 * 1000;
  await oppdaterer.tick();
  assert.equal(spurt, etterForste, 'en time senere er for tidlig for en ny runde');
});
