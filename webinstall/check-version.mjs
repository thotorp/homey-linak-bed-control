// Guards the one mistake that makes the update button useless.
//
// The app compares the project version baked into the firmware with the version
// the board reports over the native API. A firmware change that leaves that
// number alone is a change nobody is ever offered: every board keeps answering
// with the old number, and the app keeps saying it is up to date. Nothing fails,
// nothing warns, the feature is simply dead.
//
// So the build stops here, before the 15 minute compile, unless the version in
// esphome/webinstall/base.yaml has a matching entry in webinstall/changelog.json.
// Bumping the version therefore also means writing down what changed, which is
// what the app shows the user before they install it.
//
// Usage: node check-version.mjs [base.yaml] [changelog.json]

import { readFileSync } from 'node:fs';

export function versionOf(yaml) {
  // The project block of an ESPHome config, whose comments may sit between the
  // name and the version, so this spans lines rather than reading the next one.
  const found = /project:[\s\S]*?version:\s*["']([^"']+)["']/.exec(yaml);
  if (!found) throw new Error('base.yaml has no project version');
  return found[1];
}

export function check(yaml, changelog) {
  const version = versionOf(yaml);
  const entry = changelog[version];
  if (!entry) {
    const known = Object.keys(changelog).join(', ') || 'none';
    throw new Error(`changelog.json has no entry for ${version}. It has: ${known}`);
  }
  if (!entry.en) throw new Error(`the changelog entry for ${version} has no English text`);
  return version;
}

if (process.argv[1] && process.argv[1].endsWith('check-version.mjs')) {
  const [yamlPath = 'esphome/webinstall/base.yaml', logPath = 'webinstall/changelog.json'] = process.argv.slice(2);
  const version = check(readFileSync(yamlPath, 'utf8'), JSON.parse(readFileSync(logPath, 'utf8')));
  console.log(`Publishing ${version}`);
}
