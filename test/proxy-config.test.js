'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_HOST,
  DEFAULT_PORT,
  isValidHost,
  isValidPort,
  resolveProxyConfig,
} = require('../lib/proxy-config');

const settingsFrom = (values) => ({ get: (key) => values[key] });

test('no host is set before the user provides one', () => {
  // There MUST NOT be a built-in IP here: it would point every installation at
  // some random machine on the user's own network.
  const config = resolveProxyConfig(settingsFrom({}));
  assert.equal(config.host, '');
  assert.equal(DEFAULT_HOST, '');
  assert.equal(config.port, DEFAULT_PORT);
  assert.equal(config.source, 'unset');
});

test('app settings override the fallback', () => {
  const config = resolveProxyConfig(settingsFrom({ proxyHost: '192.168.10.99', proxyPort: 6054 }));
  assert.equal(config.host, '192.168.10.99');
  assert.equal(config.port, 6054);
  assert.equal(config.source, 'settings');
});

test('spaces around the host are trimmed', () => {
  assert.equal(resolveProxyConfig(settingsFrom({ proxyHost: '  10.0.0.5  ' })).host, '10.0.0.5');
});

test('an invalid host is ignored instead of taking down the app', () => {
  // env.json silently arrives empty on Homey Pro, so empty and odd values are
  // a realistic state and must not cause a crash at startup.
  for (const bad of ['', '   ', 'http://10.0.0.5', '10.0.0.5:6053', '10.0.0.5/path', null, 42]) {
    assert.equal(resolveProxyConfig(settingsFrom({ proxyHost: bad })).host, DEFAULT_HOST);
  }
});

test('an invalid port is ignored', () => {
  for (const bad of [0, -1, 65536, 6053.5, 'six', null]) {
    assert.equal(resolveProxyConfig(settingsFrom({ proxyPort: bad })).port, DEFAULT_PORT);
  }
});

test('resolveProxyConfig tolerates being called without settings', () => {
  assert.equal(resolveProxyConfig(undefined).host, DEFAULT_HOST);
  assert.equal(resolveProxyConfig(null).port, DEFAULT_PORT);
  assert.equal(resolveProxyConfig({}).source, 'unset');
});

test('the validators are strict about the format', () => {
  assert.ok(isValidHost('esphome.local'));
  assert.ok(isValidHost('192.168.10.14'));
  assert.ok(!isValidHost('a'.repeat(254)));
  assert.ok(isValidPort(6053));
  assert.ok(!isValidPort(70000));
});
