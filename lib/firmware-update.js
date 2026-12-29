'use strict';

// "Check for update" for the ESP32 running the Bluetooth proxy. What is published
// on the app's own GitHub pages is compared with what the board runs, and only
// when the user says so is the image fetched, checked and sent to the board over
// WiFi (lib/esphome-ota.js).
//
// The page is the web installer's own: an ESP Web Tools manifest with the
// version, and per chip an .ota.bin with checksum.
//
// What is refused, because a wrong image costs the user a USB cable:
//   - a board that does not say it runs the installer's firmware (the project
//     below). A custom build has things in it that the published image lacks,
//     typically web_server and a fixed IP, and they would vanish without warning;
//   - a test version ("1.3.0-test4"): it is ahead of the published one in ways a
//     version number does not tell;
//   - a chip the page has no image for.
//
// An older version is never called an update.
//
// The app can update the board itself, but only when the user turns it on, and
// preferably at an hour during the night. It never installs while a motor is
// running, and gives up a version after three attempts, so an image that will not
// go in is not tried forever. Errors that pass by themselves do not count there.
//
// The page keeps the latest versions, each in its own folder with manifest and
// image. So a board can also be put back to an older version. That only happens
// when the user asks for exactly that version: an older version is never called
// an update, and is never offered unprompted.

const https = require('node:https');
const crypto = require('node:crypto');
const { sendFirmware } = require('./esphome-ota');

const PAGE = 'https://thotorp.github.io/homey-linak-bed-control/';
// The project name is an identifier, not a link: it was set before the GitHub
// account was renamed from torp93 to thotorp, and is deliberately left as it is.
// Change it, and every board out there stops recognising itself.
const PROJECT = 'torp93.linak_bed_proxy';

const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
// A board that has to write flash and reboot gets plenty of time. The C3
// typically takes under half a minute, but a weak WiFi signal stretches it.
const RESTART_MS = 180000;
// How long a "found something" reading is worth before it has to be redone.
const FOUND_MS = 10 * 60 * 1000;

// The automation looks at the page at most once an hour. A version that fails
// three times is left alone: then it is the image or the board it sits on, and
// more attempts just do the same damage again. Errors that may well be temporary
// do not count, or a week of poor WiFi would use up all the attempts.
const AUTO_TICK_MS = 60 * 60 * 1000;
const AUTO_TRIES = 3;
const AUTO_PASSING = new Set(['OFFLINE', 'DOWNLOAD', 'OTA_CONNECT', 'BUSY']);
// With the automation off, the app still looks once a day and says so once per
// version. Without that last part the user would get the same message every day
// until he did something about it.
const NEWS_MS = 24 * 60 * 60 * 1000;

// The chip as the manifest names it, and as the header of an image numbers it.
// The number is in bytes 12-13 of the ESP image and is the last line of defence
// against sending a C3 image to an S3.
const CHIPS = Object.freeze([
  { family: 'ESP32-C3', id: 5, board: /esp32-?c3/i },
  { family: 'ESP32-C6', id: 13, board: /esp32-?c6(?!\d)/i },
  { family: 'ESP32-S3', id: 9, board: /esp32-?s3/i },
  { family: 'ESP32', id: 0, board: /^esp32dev$/i },
]);

const text = (value) => String(value === null || value === undefined ? '' : value).trim();
const coded = (message, code, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/** The chip family of an ESPHome board name ("esp32-c3-devkitm-1"), or null. */
function chipOf(model) {
  const chip = CHIPS.find((c) => c.board.test(text(model)));
  return chip ? chip.family : null;
}

/** The numbers of a released version ("1.3.0"), or null for anything else ("1.3.0-test4"). */
function release(version) {
  const found = /^v?(\d+(?:\.\d+){1,3})$/.exec(text(version));
  return found ? found[1].split('.').map(Number) : null;
}

function compare(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const difference = (a[i] || 0) - (b[i] || 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

/** Why the board cannot be updated from here ('own_build', 'test_build', 'chip'), or null. */
function refusal(info) {
  if (text(info && info.projectName).toLowerCase() !== PROJECT) return 'own_build';
  if (!release(info && info.projectVersion)) return 'test_build';
  return chipOf(info && info.model) ? null : 'chip';
}

/** GET over https, at most maxBytes, without following redirects: the pages answer directly. */
function get(url, { maxBytes = MAX_TEXT_BYTES, timeoutMs = 8000, onProgress = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const fail = (why, status) => reject(coded(`${url}: ${why}`, status === 404 ? 'NOT_PUBLISHED' : 'DOWNLOAD', { status }));
    const request = https.get(url, { headers: { 'user-agent': 'homey-app', 'cache-control': 'no-cache' } }, (response) => {
      const { statusCode } = response;
      if (statusCode !== 200) {
        response.resume();
        fail(`HTTP ${statusCode}`, statusCode);
        return;
      }
      const total = Number(response.headers['content-length']) || 0;
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) { request.destroy(new Error('too large')); return; }
        chunks.push(chunk);
        if (total) onProgress(Math.min(1, size / total));
      });
      response.on('end', () => (response.complete ? resolve(Buffer.concat(chunks)) : fail('aborted')));
      response.on('error', (error) => fail(error.message));
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error('no answer')));
    request.on('error', (error) => fail(error.message));
  });
}

/**
 * The image a manifest has for a chip: { version, url, md5, sha256 }. Throws
 * NOT_PUBLISHED when it has none, or when the entry is not what the installer
 * writes: the file must sit next to its manifest.
 */
function imageOf(manifest, family, manifestUrl) {
  const build = ((manifest && manifest.builds) || []).find((b) => b && b.chipFamily === family);
  const ota = (build && build.ota) || {};
  if (!release(manifest && manifest.version) || !/^[\w.-]+\.bin$/.test(text(ota.path)) || !/^[0-9a-f]{32}$/i.test(text(ota.md5))) {
    throw coded(`${manifestUrl}: no image for ${family}`, 'NOT_PUBLISHED');
  }
  return {
    version: text(manifest.version),
    url: new URL(ota.path, manifestUrl).href,
    md5: ota.md5.toLowerCase(),
    sha256: text(ota.sha256).toLowerCase() || null,
  };
}

/** Throws DAMAGED unless the file is the one the manifest names, and an app image for the chip. */
function checkImage(image, { md5, sha256 }, family) {
  const sum = (algorithm) => crypto.createHash(algorithm).update(image).digest('hex');
  const chip = CHIPS.find((c) => c.family === family);
  if (sum('md5') !== md5 || (sha256 && sum('sha256') !== sha256)) throw coded('the checksum of the image does not match', 'DAMAGED');
  if (image.length < 1024 || image[0] !== 0xe9 || !chip || image.readUInt16LE(12) !== chip.id) {
    throw coded(`not an app image for ${family}`, 'DAMAGED');
  }
}

/** The versions in a changelog newer than `from` and up to and including `to`, newest first. */
function between(versions, from, to) {
  const low = release(from);
  const high = release(to);
  return versions
    .map((version) => [version, release(version)])
    .filter(([, v]) => v && low && high && compare(v, low) > 0 && compare(v, high) <= 0)
    .sort((a, b) => compare(b[1], a[1]))
    .map(([version]) => version);
}

/** What is new, from { "1.1": { en, no, ... } }: [{ version, text }] in the user's language. */
function notesFromJson(changelog, from, to, language) {
  const all = changelog && typeof changelog === 'object' ? changelog : {};
  const lang = text(language).toLowerCase().slice(0, 2) || 'en';
  return between(Object.keys(all), from, to)
    .map((version) => {
      const entry = all[version] || {};
      return { version, text: text(entry[lang === 'nb' || lang === 'nn' ? 'no' : lang] || entry.en) };
    })
    .filter((note) => note.text);
}

/**
 * The changelog line for each version the page still holds, in the user's
 * language: { "1.3": "..." }. notesFromJson answers "what would I gain", which
 * is empty when the board is on the newest version. This answers "what is this
 * one", which the list of earlier versions needs whatever the board runs.
 */
function textsFromJson(changelog, versions, language) {
  const all = changelog && typeof changelog === 'object' ? changelog : {};
  const lang = text(language).toLowerCase().slice(0, 2) || 'en';
  const key = lang === 'nb' || lang === 'nn' ? 'no' : lang;
  const out = {};
  for (const version of versions || []) {
    const entry = all[version] || {};
    const line = text(entry[key] || entry.en);
    if (line) out[version] = line;
  }
  return out;
}

// One upload per board at a time, also when two beds share a proxy.
const uploading = new Set();

/**
 * The updates for one proxy. `board` is what the surroundings provide:
 *   host()      the address of the ESP32
 *   info()      the device info { projectName, projectVersion, model },
 *               asked fresh; rejects when the board does not answer
 *   ready()     throws BUSY when this is not the moment (a bed is moving)
 *   hold(on)    stay away from the board while it updates, and release it again
 *   back(ms)    resolve with the device info when the board is running again
 *   language()  the language the user reads
 *   notify(kind, version)  optional: tells the user. 'installed' after an
 *               update that happened by itself, "news" about a newer version
 *               while the automation is off
 * fetch, send and now are swapped out in tests.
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
    this._autoLookedAt = null;
    this._newsAt = null;
    this._ticking = false;
  }

  get busy() { return Boolean(this._job && this._job.running); }

  /** What the last check found, unless it was a while ago. */
  _recent() {
    return this._found && this._now() - this._found.at < FOUND_MS ? this._found : null;
  }

  /** What the view shows: nothing here waits for the network. */
  status() {
    const job = this._job;
    const found = this._recent();
    const auto = this._board.auto ? this._auto() : null;
    return {
      found: found ? { ...found.shown } : null,
      job: job ? {
        phase: job.phase, percent: job.percent, version: job.version, code: job.code || null,
      } : null,
      auto: auto ? { on: auto.on, hour: auto.hour } : null,
    };
  }

  /** Looks at the board and at the page. Throws, with a code, when either does not answer. */
  async look() {
    if (this.busy) return this.status();
    this._job = null;
    try {
      this._found = { ...await this._look(), at: this._now() };
    } catch (error) {
      this._found = null;
      this._log('firmware: could not check for an update:', (error && error.message) || error);
      throw error;
    }
    const { shown } = this._found;
    this._log(`firmware: installed ${shown.installed || '?'}, published ${shown.latest || '?'}: ${shown.state}`);
    return this.status();
  }

  async _look() {
    const info = await this._board.info().catch((error) => { throw coded((error && error.message) || 'offline', 'OFFLINE'); });
    const installed = text(info && info.projectVersion) || null;
    const refused = refusal(info);
    if (refused) return { shown: { state: refused, installed, latest: null, chip: chipOf(info && info.model), notes: [], texts: {}, versions: [] } };

    const family = chipOf(info.model);
    const manifestUrl = `${PAGE}firmware/manifest.json`;
    const image = imageOf(await this._json(manifestUrl), family, manifestUrl);
    const order = compare(release(image.version), release(installed));
    const state = order > 0 ? 'newer' : (order < 0 ? 'ahead' : 'same');

    // The changelog is optional: an update without text is better than no update.
    // It is fetched whichever way the versions compare, because the list of
    // earlier versions needs a line for each of them even when the board is on
    // the newest one, which is exactly when nothing is "new".
    const changelog = await this._json(`${PAGE}changelog.json`).catch((error) => {
      this._log('firmware: no changelog:', error.message);
      return {};
    });

    // The list of what the page holds. Without it only the way back disappears, not
    // the update, so it is allowed to fail silently.
    const versions = await this._json(`${PAGE}firmware/versions.json`)
      .then((answer) => (Array.isArray(answer && answer.versions) ? answer.versions.filter(release) : []))
      .catch((error) => {
        this._log('firmware: no version list:', error.message);
        return [];
      });

    return {
      image,
      family,
      shown: {
        state,
        installed,
        latest: image.version,
        chip: family,
        notes: notesFromJson(changelog, installed, image.version, this._board.language()),
        texts: textsFromJson(changelog, versions, this._board.language()),
        versions,
      },
    };
  }

  async _json(url) {
    const raw = await this._fetch(url, { maxBytes: MAX_TEXT_BYTES });
    try {
      return JSON.parse(raw.toString('utf8'));
    } catch (error) {
      throw coded(`${url}: not valid JSON`, 'DOWNLOAD');
    }
  }

  /**
   * Starts installing what the last check found. Returns at once: the job itself
   * continues in the background, and the view asks for status.
   */
  async install(version = null) {
    if (this.busy) return this.status();
    const found = this._recent();
    // `family` only exists when the board is on the published track. Without it the
    // last check was a refusal, and then there is nothing to install.
    if (!found || !found.family) throw coded('check for an update first', 'NOT_LOOKED');

    const image = version ? await this._imageOfVersion(found, version) : found.image;
    if (version && this._goingBack(found, version) && this._board.auto && this._auto().on) {
      // Only the way back turns the automation off. If the user deliberately picks an
      // OLDER version, the automation would bring the newer one in again within the
      // hour and make the choice meaningless. Reinstalling the same version, or picking
      // further forward in the list, does not conflict with it and leaves it alone.
      this._writeAuto({ on: false, failed: null });
      this._log('firmware: going back, so automatic updates are turned off');
    }
    if (!version) {
      if (!image) throw coded('check for an update first', 'NOT_LOOKED');
      if (found.shown.state !== 'newer') throw coded('there is no newer version', 'NOT_NEWER');
    }

    const host = this._board.host();
    if (uploading.has(host)) throw coded('the board is already being updated', 'BUSY');

    this._job = {
      running: true, phase: 'download', percent: 0, version: image.version, code: null,
    };
    this._running = this._install({ image, family: found.family }).catch((error) => {
      this._job.phase = 'failed';
      this._job.code = (error && error.code) || 'OTHER';
      this._log('firmware: the update failed:', (error && error.message) || error);
    }).finally(() => {
      this._job.running = false;
      uploading.delete(host);
    });
    return this.status();
  }

  async _install({ image, family }) {
    const host = this._board.host();
    uploading.add(host);
    // Never while a motor is running: the board reboots in the middle, and the bed
    // would be left in an arbitrary position with the link broken.
    this._board.ready();

    const file = await this._fetch(image.url, {
      maxBytes: MAX_IMAGE_BYTES,
      timeoutMs: 30000,
      onProgress: (fraction) => { this._job.percent = fraction * 0.4; },
    });
    checkImage(file, image, family);

    // The app must release its ESPHome session: the board accepts OTA while it is up,
    // but it reboots afterwards, and a client that thinks it has a live connection
    // would sit waiting for replies that never come.
    this._job.phase = 'send';
    this._job.percent = 0.4;
    await this._board.hold(true);

    try {
      await this._send({
        host,
        image: file,
        onProgress: (fraction) => { this._job.percent = 0.4 + fraction * 0.5; },
      });

      this._job.phase = 'restart';
      this._job.percent = 0.9;
      const info = await this._board.back(RESTART_MS);
      // If the board answers again but still states the old version, it has booted from
      // the old partition. Then nothing is broken, but nothing is achieved either, and
      // the user must not get "done".
      if (text(info && info.projectVersion) !== image.version) {
        throw coded(`the board is still running ${text(info && info.projectVersion) || '?'}`, 'NOT_UPDATED');
      }
      this._job.phase = 'done';
      this._job.percent = 1;
      this._log(`firmware: the board now runs ${image.version}`);
    } finally {
      await this._board.hold(false).catch(() => {});
    }
  }

  /**
   * Reports a newer version while the automation is off. Once a day, and only
   * once per version: a message that comes every day turns into noise and is not
   * read.
   */
  async _tellNews() {
    if (!this._board.notify) return;
    if (this._newsAt !== null && this._now() - this._newsAt < NEWS_MS) return;
    this._ticking = true;
    try {
      this._newsAt = this._now();
      await this.look();
      const found = this._recent();
      if (!found || found.shown.state !== 'newer') return;
      const newest = found.shown.latest;
      if (this._auto().told === newest) return;
      this._writeAuto({ told: newest });
      await this._board.notify('news', newest).catch(() => {});
    } catch (error) {
      this._log('firmware: could not check for a new version:', (error && error.message) || error);
    } finally {
      this._ticking = false;
    }
  }

  /**
   * The image of a version the user points at. Each version lives in its own
   * folder with its own manifest, so this is not the same manifest the check
   * read. The version must be in the list the check found: otherwise an old view
   * could ask for something that is no longer there.
   */
  /** Is the chosen version older than the one the board runs? */
  _goingBack(found, version) {
    const chosen = release(version);
    const current = release(found.shown.installed);
    if (!chosen || !current) return false;
    return compare(chosen, current) < 0;
  }

  async _imageOfVersion(found, version) {
    const chosen = text(version);
    if (!release(chosen)) throw coded(`${chosen} is not a version`, 'NOT_PUBLISHED');
    // The same version again is allowed. An interrupted image or a messed up file
    // system looks like the right version from outside, and then reinstalling is the
    // whole point.
    if (!(found.shown.versions || []).includes(chosen)) throw coded(`${chosen} is not on the page`, 'NOT_PUBLISHED');

    const url = `${PAGE}firmware/${encodeURIComponent(chosen)}/manifest.json`;
    const image = imageOf(await this._json(url), found.family, url);
    if (image.version !== chosen) throw coded(`${url} is of version ${image.version}`, 'NOT_PUBLISHED');
    return image;
  }

  /** The setting as stored, with sensible values whatever it holds. */
  _auto() {
    const stored = (this._board.auto && this._board.auto.read()) || {};
    const hour = Number.isInteger(stored.hour) && stored.hour >= 0 && stored.hour < 24 ? stored.hour : null;
    const failed = stored.failed && release(stored.failed.version)
      ? { version: text(stored.failed.version), count: Number(stored.failed.count) || 0 }
      : null;
    return { on: stored.on === true, hour, failed, told: text(stored.told) || null };
  }

  /** Overwrites what is named, and leaves the rest. */
  _writeAuto(changes) {
    this._board.auto.write({ ...this._auto(), ...changes });
  }

  /** Turns the automation on or off. `hour` null means any time of day. */
  setAuto({ on = false, hour = null } = {}) {
    if (!this._board.auto) throw coded('this board does not update itself', 'NO_AUTO');
    const validHour = Number.isInteger(hour) && hour >= 0 && hour < 24 ? hour : null;
    // The count from earlier attempts is reset: the user has made a new choice.
    this._writeAuto({ on: on === true, hour: validHour, failed: null });
    this._autoLookedAt = null;
    return this.status();
  }

  /** Is this the hour? With no chosen hour every hour will do. */
  _autoNow() {
    const { on, hour } = this._auto();
    if (!on) return false;
    return hour === null || this._board.auto.hour() === hour;
  }

  /**
   * Called by a clock in app.js. Does nothing unless the user has turned the
   * automation on, it is the right hour, and an hour has passed since last time.
   */
  async tick() {
    if (!this._board.auto || this.busy || this._ticking) return;
    if (!this._auto().on) {
      await this._tellNews();
      return;
    }
    if (!this._autoNow()) return;
    if (this._autoLookedAt !== null && this._now() - this._autoLookedAt < AUTO_TICK_MS) return;

    this._ticking = true;
    try {
      this._autoLookedAt = this._now();
      await this.look();
      const found = this._recent();
      if (!found || found.shown.state !== 'newer') return;

      const auto = this._auto();
      const version = found.shown.latest;
      const attempts = auto.failed && auto.failed.version === version ? auto.failed.count : 0;
      if (attempts >= AUTO_TRIES) {
        this._log(`firmware: giving up on ${version} after ${attempts} attempts`);
        return;
      }
      // The hour may have passed while we read the page, and a bed may have started to
      // move.
      if (this.busy || !this._autoNow()) return;

      await this.install();
      await this._running;

      const job = this._job || {};
      if (job.phase === 'done') {
        this._writeAuto({ failed: null });
        if (this._board.notify) {
          await this._board.notify('installed', version).catch(() => {});
        }
        return;
      }
      // The board was gone, or the download broke. That says nothing about the image,
      // so it must not use up one of the three attempts.
      if (AUTO_PASSING.has(job.code)) {
        this._log(`firmware: ${version} did not go in now (${job.code}), will try again later`);
        return;
      }
      this._writeAuto({ failed: { version, count: attempts + 1 } });
    } catch (error) {
      this._log('firmware: automatic update failed:', (error && error.message) || error);
    } finally {
      this._ticking = false;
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
  textsFromJson,
  AUTO_TICK_MS,
  AUTO_TRIES,
  NEWS_MS,
  AUTO_PASSING,
  isUpdating: (host) => uploading.has(host),
};
