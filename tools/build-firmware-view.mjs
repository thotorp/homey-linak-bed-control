// Builds drivers/bed/repair/firmware.html from settings/index.html.
//
//   node tools/build-firmware-view.mjs          writes the view
//   node tools/build-firmware-view.mjs --check  fails when the view is out of date
//
// The same firmware page is shown in two places: in the app settings, and under
// Repair on a bed. Neither can load a script the other uses, so one is built from the
// other. Edit settings/index.html between the firmware:begin and firmware:end marks,
// and run this. test/firmware-view.test.js runs the check.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, 'drivers/bed/repair/firmware.html');
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const page = read(path.join(root, 'settings/index.html'));

function between(begin, end) {
  const from = page.indexOf(begin);
  const to = page.indexOf(end);
  if (from < 0 || to < from) throw new Error(`settings/index.html: no ${begin} ... ${end}`);
  return page.slice(from + begin.length, to).replace(/^\n/, '').trimEnd();
}

const markup = between('<!-- firmware:begin -->', '<!-- firmware:end -->')
  // Homey draws the title itself in the header.
  .replace(/^.*<h2.*\n/, '');
const code = between('// firmware:begin', '// firmware:end').replace(/^ {6}/gm, '    ');

const table = page.slice(page.indexOf('const STRINGS = {'), page.indexOf('\n    };\n') + 7);
const strings = vm.runInNewContext(`${table}; STRINGS`);
const picked = {};
for (const [language, texts] of Object.entries(strings)) {
  picked[language] = Object.fromEntries(Object.entries(texts)
    .filter(([key]) => key.startsWith('fw') || key.startsWith('err_')));
}
const texts = JSON.stringify(picked, null, 2).replace(/\n/g, '\n  ');

const view = `<!--
  "Board and firmware" under Repair on a bed.

  BUILT by tools/build-firmware-view.mjs from settings/index.html. Do not edit it here.

  Homey injects homey.js itself, do not add it here.
-->
<style>
  .lbf { padding: 0 24px 24px; line-height: 1.5; }
  .lbf p.hint { margin: 0 0 14px; opacity: 0.75; font-size: 0.9em; }
  .lbf label { display: block; margin: 22px 0 4px; font-weight: 600; font-size: 0.95em; }
  .lbf .row { display: flex; gap: 10px; margin: 10px 0; align-items: center; }
  .lbf button, .lbf select { flex: 1; min-width: 0; padding: 10px; font-size: 0.95em; border-radius: 6px;
                             border: 1px solid rgba(128,128,128,0.4); background: transparent; color: inherit; }
  .lbf button { cursor: pointer; }
  .lbf button.primary { background: #004B76; border-color: #004B76; color: #fff; }
  .lbf button[disabled] { opacity: 0.5; cursor: default; }
  .lbf .ok { color: #1a8a3c; }
  .lbf .bad { color: #c0392b; }
  .lbf .diag { display: flex; justify-content: space-between; gap: 12px; padding: 7px 0;
               border-bottom: 1px solid rgba(128,128,128,0.2); font-size: 0.9em; }
  .lbf .diag span { opacity: 0.7; }
  .lbf .diag b { text-align: right; overflow-wrap: anywhere; }
  .lbf .verdict { margin: 14px 0 0; }
  .lbf .bar { height: 8px; border-radius: 4px; background: rgba(128,128,128,0.25); overflow: hidden; margin: 12px 0; }
  .lbf .bar div { height: 100%; width: 0; background: #004B76; transition: width 0.3s; }
  .lbf #fwResult .hint { margin: 8px 0 0; }
  .lbf #fwResult { margin-bottom: 12px; }
</style>

<div class="lbf">
${markup}
</div>

<script type="application/javascript">
(function (view) {
  const STRINGS = ${texts};

  let T = STRINGS.en;
  let languageTag = 'en';
  let lastFound = null;

  // English at the bottom: a key missing in a language falls back to English.
  function useLanguage(tag) {
    const chosen = STRINGS[tag === 'nb' || tag === 'nn' ? 'no' : tag];
    if (!chosen) return;
    languageTag = tag;
    T = Object.assign({}, STRINGS.en, chosen);
    document.querySelectorAll('.lbf [data-i18n]').forEach(function (el) {
      const key = el.getAttribute('data-i18n');
      if (T[key]) el.textContent = T[key];
    });
  }

  // The page's calls, answered by the handlers in drivers/bed/driver.js. They have the
  // names of the calls, and run the same functions in api.js.
  const Homey = {
    api: function (method, path, body, done) { view.emit(path.slice(1), body, done); },
    confirm: function (text, icon, done) { return view.confirm(text, 'warning', done); },
  };

  function firmwarePage() {
${code}
    openFirmware(true);
  }

  useLanguage(String(navigator.language || 'en').toLowerCase().slice(0, 2));
  // The driver knows the language Homey is set to. Without an answer the guess stays.
  let started = false;
  function start() {
    if (started) return;
    started = true;
    try { view.setTitle(T.fwTitle); } catch (error) { /* Homey's own header */ }
    firmwarePage();
  }
  setTimeout(start, 2000);
  view.emit('getLanguage', null, function (error, tag) {
    if (!error && tag && !started) useLanguage(tag);
    start();
  });
})(Homey);
</script>
`;

if (process.argv.includes('--check')) {
  if (!fs.existsSync(target) || read(target) !== view) {
    console.error('drivers/bed/repair/firmware.html is out of date: run node tools/build-firmware-view.mjs');
    process.exit(1);
  }
} else {
  fs.writeFileSync(target, view);
  console.log(`wrote ${path.relative(root, target)}`);
}
