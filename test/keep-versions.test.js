'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

const PAGE = 'https://page.example/firmware/';
const FILE = 'board.ota.bin';
const manifestOf = (version) => ({
  name: 'Board',
  version,
  builds: [{
    chipFamily: 'ESP32-C3',
    ota: { path: FILE, md5: createHash('md5').update(`image ${version}`).digest('hex') },
    parts: [],
  }],
});

/** Publishes `current` on top of a page that has `online`, newest first. */
async function publish(t, current, online, withdrawn) {
  const { keepVersions } = await import('../webinstall/keep-versions.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-versions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifestOf(current)));
  fs.writeFileSync(path.join(dir, FILE), `image ${current}`);
  const files = {
    'manifest.json': JSON.stringify(manifestOf(online[0])),
    'versions.json': JSON.stringify({ versions: online }),
    [FILE]: `image ${online[0]}`,
  };
  for (const version of online) {
    files[`${version}/manifest.json`] = JSON.stringify(manifestOf(version));
    files[`${version}/${FILE}`] = `image ${version}`;
  }
  const get = async (url) => {
    const body = files[url.slice(PAGE.length)];
    return body === undefined ? null : Buffer.from(body);
  };
  const versions = await keepVersions({ dir, page: PAGE, keep: 5, get, withdrawn });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'versions.json'), 'utf8')).versions, versions);
  return { versions, folders: fs.readdirSync(dir).filter((name) => /^\d/.test(name)).sort() };
}

test('a withdrawn version is left behind, and the others are kept', async (t) => {
  assert.deepEqual(await publish(t, '1.7', ['1.1', '1.0'], []), { versions: ['1.7', '1.1', '1.0'], folders: ['1.0', '1.1', '1.7'] });
  assert.deepEqual(await publish(t, '1.7', ['1.1', '1.0'], ['1.0']), { versions: ['1.7', '1.1'], folders: ['1.1', '1.7'] });
  assert.deepEqual(await publish(t, '1.1', ['1.1', '1.0'], ['1.0']), { versions: ['1.1'], folders: ['1.1'] });
});

test('a withdrawn version cannot be published again', async (t) => {
  await assert.rejects(publish(t, '1.0', ['1.1'], ['1.0']), /1\.0 is withdrawn/);
});

test('the version that is being published is not withdrawn, and each withdrawal says why', async () => {
  const { versionOf } = await import('../webinstall/check-version.mjs');
  const root = path.join(__dirname, '..');
  const withdrawn = JSON.parse(fs.readFileSync(path.join(root, 'webinstall/withdrawn.json'), 'utf8'));
  assert.ok('1.0' in withdrawn);
  assert.ok(!(versionOf(fs.readFileSync(path.join(root, 'esphome/webinstall/base.yaml'), 'utf8')) in withdrawn));
  for (const reason of Object.values(withdrawn)) assert.ok(reason.length > 20);
});
