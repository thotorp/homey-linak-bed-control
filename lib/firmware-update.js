'use strict';

// «Se etter oppdatering» for ESP32-en som kjører Bluetooth-proxyen. Det som er
// publisert på appens egne GitHub-sider sammenlignes med det kortet kjører, og
// bare når brukeren sier fra hentes bildet, sjekkes og sendes til kortet over
// WiFi (lib/esphome-ota.js).
//
// Siden er web-installerens egen: et ESP Web Tools-manifest med versjonen, og
// per brikke en .ota.bin med sjekksum.
//
// Hva som nektes, fordi feil bilde koster brukeren USB-kabelen:
//   - et kort som ikke sier at det kjører installerens firmware (prosjektet
//     under). Et eget bygg har ting i seg som det publiserte bildet ikke har,
//     typisk web_server og fast IP, og de ville forsvunnet uten forvarsel;
//   - en testversjon («1.3.0-test4»): den ligger foran den publiserte på måter
//     et versjonsnummer ikke forteller;
//   - en brikke siden ikke har bilde for.
//
// En eldre versjon kalles aldri en oppdatering.
//
// Ingenting installeres av seg selv. Geberit-appen har automatisk oppdatering,
// men den hviler på filer (versions.json, changelog.json) som denne siden ikke
// publiserer ennå, og en oppdatering som skjer uten at noen ser på er feil sted
// å begynne når sengen kan stå midt i en bevegelse.

const https = require('node:https');
const crypto = require('node:crypto');
const { sendFirmware } = require('./esphome-ota');

const PAGE = 'https://thotorp.github.io/homey-linak-bed-control/';
// Prosjektnavnet er en identifikator, ikke en lenke: det ble satt før
// GitHub-kontoen ble omdøpt fra torp93 til thotorp, og står med vilje igjen.
// Endres det, slutter alle kort der ute å kjenne seg igjen.
const PROJECT = 'torp93.linak_bed_proxy';

const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
// Et kort som skal skrive flash og starte på nytt får god tid. C3-en bruker
// typisk under et halvt minutt, men et svakt WiFi-signal strekker det.
const RESTART_MS = 180000;
// Hva en avlesning av «fant noe» er verdt før den må gjøres på nytt.
const FOUND_MS = 10 * 60 * 1000;

// Brikken slik manifestet navngir den, og slik hodet på et bilde nummererer
// den. Tallet står i byte 12-13 av ESP-bildet og er siste skanse mot å sende
// et C3-bilde til en S3.
const CHIPS = Object.freeze([
  { family: 'ESP32-C3', id: 5, board: /esp32-?c3/i },
  { family: 'ESP32-C6', id: 13, board: /esp32-?c6(?!\d)/i },
  { family: 'ESP32-S3', id: 9, board: /esp32-?s3/i },
  { family: 'ESP32', id: 0, board: /^esp32dev$/i },
]);

const text = (value) => String(value === null || value === undefined ? '' : value).trim();
const coded = (message, code, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/** Brikkefamilien til et ESPHome-kortnavn («esp32-c3-devkitm-1»), eller null. */
function chipOf(model) {
  const chip = CHIPS.find((c) => c.board.test(text(model)));
  return chip ? chip.family : null;
}

/** Tallene i en utgitt versjon («1.3.0»), eller null for alt annet («1.3.0-test4»). */
function release(version) {
  const found = /^v?(\d+(?:\.\d+){1,3})$/.exec(text(version));
  return found ? found[1].split('.').map(Number) : null;
}

function compare(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const forskjell = (a[i] || 0) - (b[i] || 0);
    if (forskjell) return Math.sign(forskjell);
  }
  return 0;
}

/** Hvorfor kortet ikke kan oppdateres herfra ('own_build', 'test_build', 'chip'), eller null. */
function refusal(info) {
  if (text(info && info.projectName).toLowerCase() !== PROJECT) return 'own_build';
  if (!release(info && info.projectVersion)) return 'test_build';
  return chipOf(info && info.model) ? null : 'chip';
}

/** GET over https, høyst maxBytes, uten å følge omdirigering: sidene svarer direkte. */
function get(url, { maxBytes = MAX_TEXT_BYTES, timeoutMs = 8000, onProgress = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const feilet = (hvorfor, status) => reject(coded(`${url}: ${hvorfor}`, status === 404 ? 'NOT_PUBLISHED' : 'DOWNLOAD', { status }));
    const request = https.get(url, { headers: { 'user-agent': 'homey-app', 'cache-control': 'no-cache' } }, (response) => {
      const { statusCode } = response;
      if (statusCode !== 200) {
        response.resume();
        feilet(`HTTP ${statusCode}`, statusCode);
        return;
      }
      const total = Number(response.headers['content-length']) || 0;
      const biter = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) { request.destroy(new Error('for stort')); return; }
        biter.push(chunk);
        if (total) onProgress(Math.min(1, size / total));
      });
      response.on('end', () => (response.complete ? resolve(Buffer.concat(biter)) : feilet('brøt av')));
      response.on('error', (error) => feilet(error.message));
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error('ikke noe svar')));
    request.on('error', (error) => feilet(error.message));
  });
}

/**
 * Bildet et manifest har for en brikke: { version, url, md5, sha256 }. Kaster
 * NOT_PUBLISHED når det ikke har noe, eller når oppføringen ikke er den
 * installeren skriver: filen skal stå ved siden av manifestet sitt.
 */
function imageOf(manifest, family, manifestUrl) {
  const build = ((manifest && manifest.builds) || []).find((b) => b && b.chipFamily === family);
  const ota = (build && build.ota) || {};
  if (!release(manifest && manifest.version) || !/^[\w.-]+\.bin$/.test(text(ota.path)) || !/^[0-9a-f]{32}$/i.test(text(ota.md5))) {
    throw coded(`${manifestUrl}: ingen bilde for ${family}`, 'NOT_PUBLISHED');
  }
  return {
    version: text(manifest.version),
    url: new URL(ota.path, manifestUrl).href,
    md5: ota.md5.toLowerCase(),
    sha256: text(ota.sha256).toLowerCase() || null,
  };
}

/** Kaster DAMAGED med mindre filen er den manifestet navngir, og et app-bilde for brikken. */
function checkImage(image, { md5, sha256 }, family) {
  const sum = (slag) => crypto.createHash(slag).update(image).digest('hex');
  const chip = CHIPS.find((c) => c.family === family);
  if (sum('md5') !== md5 || (sha256 && sum('sha256') !== sha256)) throw coded('sjekksummen på bildet stemmer ikke', 'DAMAGED');
  if (image.length < 1024 || image[0] !== 0xe9 || !chip || image.readUInt16LE(12) !== chip.id) {
    throw coded(`ikke et app-bilde for ${family}`, 'DAMAGED');
  }
}

/** Versjonene i en endringslogg som er nyere enn `from` og til og med `to`, nyest først. */
function between(versions, from, to) {
  const lav = release(from);
  const hoy = release(to);
  return versions
    .map((version) => [version, release(version)])
    .filter(([, v]) => v && lav && hoy && compare(v, lav) > 0 && compare(v, hoy) <= 0)
    .sort((a, b) => compare(b[1], a[1]))
    .map(([version]) => version);
}

/** Hva som er nytt, fra { "1.1": { en, no, ... } }: [{ version, text }] på brukerens språk. */
function notesFromJson(changelog, from, to, language) {
  const alle = changelog && typeof changelog === 'object' ? changelog : {};
  const sprak = text(language).toLowerCase().slice(0, 2) || 'en';
  return between(Object.keys(alle), from, to)
    .map((version) => {
      const oppslag = alle[version] || {};
      return { version, text: text(oppslag[sprak === 'nb' || sprak === 'nn' ? 'no' : sprak] || oppslag.en) };
    })
    .filter((note) => note.text);
}

// Én opplasting per kort om gangen, også når to senger deler proxy.
const uploading = new Set();

/**
 * Oppdateringene til én proxy. `board` er det omgivelsene gir:
 *   host()      adressen til ESP32-en
 *   info()      enhetsinformasjonen { projectName, projectVersion, model },
 *               ferskt spurt; avvises når kortet ikke svarer
 *   ready()     kaster BUSY når det ikke er øyeblikket (en seng er i bevegelse)
 *   hold(on)    hold deg unna kortet mens det oppdateres, og slipp det igjen
 *   back(ms)    innfris med enhetsinformasjonen når kortet kjører igjen
 *   language()  språket brukeren leser
 * fetch, send og now byttes ut i tester.
 */
class FirmwareUpdater {
  constructor({ board, log = () => {}, fetch = get, send = sendFirmware, now = Date.now }) {
    this._board = board;
    this._log = log;
    this._fetch = fetch;
    this._send = send;
    this._now = now;
    this._found = null;
    this._job = null;
    this._running = null;
  }

  get busy() { return Boolean(this._job && this._job.running); }

  /** Det siste søket fant, med mindre det er en stund siden. */
  _recent() {
    return this._found && this._now() - this._found.at < FOUND_MS ? this._found : null;
  }

  /** Det visningen viser: ingenting her venter på nettverket. */
  status() {
    const job = this._job;
    const found = this._recent();
    return {
      found: found ? { ...found.shown } : null,
      job: job ? {
        phase: job.phase, percent: job.percent, version: job.version, code: job.code || null,
      } : null,
    };
  }

  /** Ser på kortet og på siden. Kaster, med kode, når en av dem ikke svarer. */
  async look() {
    if (this.busy) return this.status();
    this._job = null;
    try {
      this._found = { ...await this._look(), at: this._now() };
    } catch (error) {
      this._found = null;
      this._log('firmware: fant ikke ut av oppdateringen:', (error && error.message) || error);
      throw error;
    }
    const { shown } = this._found;
    this._log(`firmware: installert ${shown.installed || '?'}, publisert ${shown.latest || '?'}: ${shown.state}`);
    return this.status();
  }

  async _look() {
    const info = await this._board.info().catch((error) => { throw coded((error && error.message) || 'offline', 'OFFLINE'); });
    const installed = text(info && info.projectVersion) || null;
    const nei = refusal(info);
    if (nei) return { shown: { state: nei, installed, latest: null, chip: chipOf(info && info.model), notes: [] } };

    const family = chipOf(info.model);
    const manifestUrl = `${PAGE}firmware/manifest.json`;
    const image = imageOf(await this._json(manifestUrl), family, manifestUrl);
    const orden = compare(release(image.version), release(installed));
    const state = orden > 0 ? 'newer' : (orden < 0 ? 'ahead' : 'same');

    // Endringsloggen er valgfri: siden publiserer den ikke i dag, og en
    // oppdatering uten tekst er bedre enn ingen oppdatering.
    const changelog = state === 'newer'
      ? await this._json(`${PAGE}changelog.json`).catch((error) => {
        this._log('firmware: ingen endringslogg:', error.message);
        return {};
      })
      : {};

    return {
      image,
      family,
      shown: {
        state,
        installed,
        latest: image.version,
        chip: family,
        notes: notesFromJson(changelog, installed, image.version, this._board.language()),
      },
    };
  }

  async _json(url) {
    const rå = await this._fetch(url, { maxBytes: MAX_TEXT_BYTES });
    try {
      return JSON.parse(rå.toString('utf8'));
    } catch (error) {
      throw coded(`${url}: ikke gyldig JSON`, 'DOWNLOAD');
    }
  }

  /**
   * Starter installasjonen av det siste søket fant. Svarer med én gang: selve
   * jobben går videre i bakgrunnen, og visningen spør om status.
   */
  install() {
    if (this.busy) return this.status();
    const funnet = this._recent();
    if (!funnet || !funnet.image) throw coded('se etter en oppdatering først', 'NOT_LOOKED');
    if (funnet.shown.state !== 'newer') throw coded('det er ingen nyere versjon', 'NOT_NEWER');

    const host = this._board.host();
    if (uploading.has(host)) throw coded('kortet oppdateres allerede', 'BUSY');

    this._job = {
      running: true, phase: 'download', percent: 0, version: funnet.image.version, code: null,
    };
    this._running = this._install(funnet).catch((error) => {
      this._job.phase = 'failed';
      this._job.code = (error && error.code) || 'OTHER';
      this._log('firmware: oppdateringen feilet:', (error && error.message) || error);
    }).finally(() => {
      this._job.running = false;
      uploading.delete(host);
    });
    return this.status();
  }

  async _install({ image, family }) {
    const host = this._board.host();
    uploading.add(host);
    // Aldri mens en motor går: kortet starter på nytt midt i, og sengen ville
    // blitt stående i en vilkårlig stilling med linken brutt.
    this._board.ready();

    const fil = await this._fetch(image.url, {
      maxBytes: MAX_IMAGE_BYTES,
      timeoutMs: 30000,
      onProgress: (andel) => { this._job.percent = andel * 0.4; },
    });
    checkImage(fil, image, family);

    // Appen må slippe ESPHome-økten sin: kortet tar imot OTA mens den står,
    // men det starter på nytt etterpå, og en klient som tror den har en levende
    // forbindelse ville sittet og ventet på svar som aldri kommer.
    this._job.phase = 'send';
    this._job.percent = 0.4;
    await this._board.hold(true);

    try {
      await this._send({
        host,
        image: fil,
        onProgress: (andel) => { this._job.percent = 0.4 + andel * 0.5; },
      });

      this._job.phase = 'restart';
      this._job.percent = 0.9;
      const info = await this._board.back(RESTART_MS);
      // Kortet svarer igjen, men sier det fortsatt den gamle versjonen, har det
      // startet fra den gamle partisjonen. Da er ingenting ødelagt, men heller
      // ingenting oppnådd, og brukeren skal ikke få «ferdig».
      if (text(info && info.projectVersion) !== image.version) {
        throw coded(`kortet kjører fortsatt ${text(info && info.projectVersion) || '?'}`, 'NOT_UPDATED');
      }
      this._job.phase = 'done';
      this._job.percent = 1;
      this._log(`firmware: kortet kjører nå ${image.version}`);
    } finally {
      await this._board.hold(false).catch(() => {});
    }
  }
}

module.exports = {
  FirmwareUpdater,
  PAGE,
  PROJECT,
  CHIPS,
  chipOf,
  release,
  compare,
  refusal,
  imageOf,
  checkImage,
  between,
  notesFromJson,
  isUpdating: (host) => uploading.has(host),
};
