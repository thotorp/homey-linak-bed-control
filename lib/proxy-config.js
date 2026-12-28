'use strict';

// Where the ESPHome BLE proxy is.
//
// env.json is not delivered on Homey Pro (it arrives silently empty through
// `app run --remote`), so the value comes from the app settings with a fallback
// here in lib/.

const SETTING_HOST = 'proxyHost';
const SETTING_PORT = 'proxyPort';
// The encryption key from `api: encryption: key:` in the ESPHome configuration.
// Empty means an unencrypted API, which is what our web installer sets up. New
// ESPHome setups generate a key by default, and a proxy the user already has for
// something else almost always has it on.
const SETTING_KEY = 'proxyKey';

// No default host. The address is always the user's own ESP32, and a built-in IP
// here would have pointed every installation at some random machine on the user's
// own network (it was the developer's own proxy). Without a saved address the app
// should say so clearly instead of writing blind.
const DEFAULT_HOST = '';
const DEFAULT_PORT = 6053;

const isValidHost = (value) => {
  if (typeof value !== 'string') return false;
  const host = value.trim();
  if (!host || host.length > 253) return false;
  return /^[a-zA-Z0-9._-]+$/.test(host);
};

const isValidPort = (value) => Number.isInteger(value) && value > 0 && value <= 65535;

// The key is 32 bytes of base64. Empty is valid: it means unencrypted.
const isValidKey = (value) => {
  if (value === null || value === undefined || value === '') return true;
  if (typeof value !== 'string') return false;
  const text = value.trim().replace(/^["']|["']$/g, '');
  if (!text) return true;
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text)) return false;
  return Buffer.from(text, 'base64').length === 32;
};

const cleanKey = (value) => String(value || '').trim().replace(/^["']|["']$/g, '');

function resolveProxyConfig(settings) {
  let host = DEFAULT_HOST;
  let port = DEFAULT_PORT;
  let key = '';
  let source = 'unset';

  if (settings && typeof settings.get === 'function') {
    const storedHost = settings.get(SETTING_HOST);
    if (isValidHost(storedHost)) {
      host = storedHost.trim();
      source = 'settings';
    }

    const storedPort = Number(settings.get(SETTING_PORT));
    if (isValidPort(storedPort)) port = storedPort;

    const storedKey = cleanKey(settings.get(SETTING_KEY));
    if (isValidKey(storedKey)) key = storedKey;
  }

  return { host, port, key, source };
}

module.exports = {
  DEFAULT_HOST,
  DEFAULT_PORT,
  SETTING_HOST,
  SETTING_PORT,
  SETTING_KEY,
  cleanKey,
  isValidHost,
  isValidKey,
  isValidPort,
  resolveProxyConfig,
};
