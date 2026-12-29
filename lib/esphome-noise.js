'use strict';

// Encrypted ESPHome API: Noise_NNpsk0_25519_ChaChaPoly_SHA256.
//
// ESPHome generates an encryption key by default in new setups, and a proxy that
// already does something else for the user usually has it on. Without this layer
// people would have to reflash the board just to use the app.
//
// Everything here is written against ESPHome's own server code
// (components/noise/noise.h and components/api/api_frame_helper_noise.cpp), not
// from memory:
//
//   frame          = 0x01, length (2 bytes, big endian), payload
//   handshake      = status byte (0x00 = ok, 0x01 = rejected + reason)
//                    followed by the Noise message
//   prologue       = "NoiseAPIInit" + the length of the client hello (2 bytes) +
//                    the client hello itself. The server builds it from what WE
//                    sent, so it must be recreated exactly.
//   server hello   = 0x01, device name, 0x00, MAC, 0x00
//   transport      = encrypted(type (2 bytes), length (2 bytes), payload)
//
// No new dependencies: X25519 and ChaCha20-Poly1305 are in Node itself.
// That is a requirement both for Homey's memory and for certification.

const crypto = require('node:crypto');
const { problem } = require('./messages');

const PROTOCOL_NAME = 'Noise_NNpsk0_25519_ChaChaPoly_SHA256';
const PROLOGUE_INIT = Buffer.from('NoiseAPIInit', 'ascii');

const FRAME_INDICATOR = 0x01;
const FRAME_HEADER_SIZE = 3;
const HANDSHAKE_STATUS_OK = 0x00;

// This text is a wire contract in ESPHome: it is the one reason clients are
// expected to recognise, and it always means a wrong key.
const MAC_FAILURE = 'Handshake MAC failure';

const EMPTY = Buffer.alloc(0);

const sha256 = (...parts) => crypto.createHash('sha256').update(Buffer.concat(parts)).digest();
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// HKDF as Noise defines it: two or three outputs, each derived from the previous
// one. No salt, no info.
function hkdf(chainingKey, input, outputs) {
  const temp = hmac(chainingKey, input);
  const one = hmac(temp, Buffer.from([0x01]));
  const two = hmac(temp, Buffer.concat([one, Buffer.from([0x02])]));
  if (outputs === 2) return [one, two];
  const three = hmac(temp, Buffer.concat([two, Buffer.from([0x03])]));
  return [one, two, three];
}

// Noise nonce for ChaChaPoly: four zero bytes, then the counter as 64-bit little
// endian. The wrong order here gives a "MAC failure" that looks like a wrong key.
function nonceBuffer(counter) {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64LE(counter, 4);
  return nonce;
}

function encrypt(key, counter, ad, plaintext) {
  const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonceBuffer(counter), {
    authTagLength: 16,
  });
  cipher.setAAD(ad);
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

function decrypt(key, counter, ad, data) {
  if (data.length < 16) throw new Error('Encrypted frame is too short to hold its MAC');
  const tag = data.subarray(data.length - 16);
  const body = data.subarray(0, data.length - 16);
  const decipher = crypto.createDecipheriv('chacha20-poly1305', key, nonceBuffer(counter), {
    authTagLength: 16,
  });
  decipher.setAAD(ad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

// The Noise state: chaining key, hash and current symmetric key.
class SymmetricState {
  constructor(protocolName) {
    const name = Buffer.from(protocolName, 'ascii');
    // The name is longer than 32 bytes, so h starts as the hash of it.
    this.h = name.length <= 32
      ? Buffer.concat([name, Buffer.alloc(32 - name.length)])
      : sha256(name);
    this.ck = this.h;
    this.k = null;
    this.n = 0n;
  }

  mixHash(data) {
    this.h = sha256(this.h, data);
  }

  mixKey(input) {
    const [ck, k] = hkdf(this.ck, input, 2);
    this.ck = ck;
    this.k = k;
    this.n = 0n;
  }

  mixKeyAndHash(input) {
    const [ck, tempH, tempK] = hkdf(this.ck, input, 3);
    this.ck = ck;
    this.mixHash(tempH);
    this.k = tempK;
    this.n = 0n;
  }

  encryptAndHash(plaintext) {
    if (!this.k) {
      this.mixHash(plaintext);
      return plaintext;
    }
    const ciphertext = encrypt(this.k, this.n, this.h, plaintext);
    this.n += 1n;
    this.mixHash(ciphertext);
    return ciphertext;
  }

  decryptAndHash(ciphertext) {
    if (!this.k) {
      this.mixHash(ciphertext);
      return ciphertext;
    }
    const plaintext = decrypt(this.k, this.n, this.h, ciphertext);
    this.n += 1n;
    this.mixHash(ciphertext);
    return plaintext;
  }

  split() {
    return hkdf(this.ck, EMPTY, 2);
  }
}

// A finished key with its own counter, one per direction.
class TransportKey {
  constructor(key) {
    this.key = key;
    this.counter = 0n;
  }

  seal(plaintext) {
    const out = encrypt(this.key, this.counter, EMPTY, plaintext);
    this.counter += 1n;
    return out;
  }

  open(ciphertext) {
    const out = decrypt(this.key, this.counter, EMPTY, ciphertext);
    this.counter += 1n;
    return out;
  }
}

const x25519 = {
  generate() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
    const jwk = publicKey.export({ format: 'jwk' });
    return { publicKey, privateKey, raw: Buffer.from(jwk.x, 'base64url') };
  },
  // Raw bytes into a key Node will compute with. JWK is the only way in that does
  // not require hand-built DER.
  fromRaw(raw) {
    return crypto.createPublicKey({
      key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(raw).toString('base64url') },
      format: 'jwk',
    });
  },
  shared(privateKey, remoteRaw) {
    return crypto.diffieHellman({ privateKey, publicKey: x25519.fromRaw(remoteRaw) });
  },
};

// Wraps a payload in ESPHome's frame format.
function frame(payload) {
  const header = Buffer.alloc(FRAME_HEADER_SIZE);
  header[0] = FRAME_INDICATOR;
  header.writeUInt16BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

// Normalises the key the user pastes in. ESPHome states it as 32 bytes in base64,
// and people include spaces and quotes from the YAML.
function parseKey(value) {
  const text = String(value || '').trim().replace(/^["']|["']$/g, '');
  if (!text) throw problem('badKey', 'No encryption key was given.');
  const key = Buffer.from(text, 'base64');
  if (key.length !== 32) {
    throw problem('badKey', 'That does not look like an ESPHome encryption key. It is 32 bytes of base64, as in the api: encryption: key: line.');
  }
  return key;
}

const STATE = Object.freeze({
  HELLO: 'hello',
  HANDSHAKE: 'handshake',
  READY: 'ready',
  FAILED: 'failed',
});

class NoiseSession {
  // `expectedName` is checked against the name the server states, when set. We
  // rarely know the name in advance, so the default is not to require it.
  constructor(key, { expectedName = null } = {}) {
    this.psk = Buffer.isBuffer(key) ? key : parseKey(key);
    if (this.psk.length !== 32) throw problem('badKey', 'The encryption key must be 32 bytes.');
    this.expectedName = expectedName;
    this.state = STATE.HELLO;
    this.serverName = null;
    this.serverMac = null;
    this._send = null;
    this._receive = null;
  }

  get isReady() {
    return this.state === STATE.READY;
  }

  // The client hello is empty. The server ignores the contents, but it goes into the
  // prologue, so what is sent here must be the same as what is counted in below.
  start() {
    this._clientHello = EMPTY;
    return [frame(this._clientHello)];
  }

  // Takes the payload from one frame and answers with the frames to send.
  readHandshakeFrame(payload) {
    if (this.state === STATE.HELLO) return this._readServerHello(payload);
    if (this.state === STATE.HANDSHAKE) return this._readHandshake(payload);
    throw new Error('The encrypted session received a handshake frame after it was established');
  }

  _readServerHello(payload) {
    if (!payload.length) throw this._fail('The proxy sent an empty hello');
    if (payload[0] !== 0x01) {
      throw this._fail(`The proxy asked for API protocol ${payload[0]}, which this app does not speak`);
    }

    const parts = payload.subarray(1).toString('utf8').split('\0');
    this.serverName = parts[0] || null;
    this.serverMac = parts[1] || null;

    if (this.expectedName && this.serverName && this.expectedName !== this.serverName) {
      throw this._fail(`Expected to reach ${this.expectedName}, but ${this.serverName} answered`);
    }

    // The prologue as the server builds it: fixed text, the length of the client
    // hello, and the client hello itself.
    const helloLength = Buffer.alloc(2);
    helloLength.writeUInt16BE(this._clientHello.length, 0);

    this.ss = new SymmetricState(PROTOCOL_NAME);
    this.ss.mixHash(Buffer.concat([PROLOGUE_INIT, helloLength, this._clientHello]));
    // psk0: the key is mixed in first of all in the first message.
    this.ss.mixKeyAndHash(this.psk);

    this.ephemeral = x25519.generate();
    this.ss.mixHash(this.ephemeral.raw);
    // With a PSK the `e` token also does a mixKey. Without this line the handshake
    // fails with MAC failure, which looks like a wrong key.
    this.ss.mixKey(this.ephemeral.raw);

    const message = Buffer.concat([this.ephemeral.raw, this.ss.encryptAndHash(EMPTY)]);
    this.state = STATE.HANDSHAKE;
    return [frame(Buffer.concat([Buffer.from([HANDSHAKE_STATUS_OK]), message]))];
  }

  _readHandshake(payload) {
    if (!payload.length) throw this._fail('The proxy sent an empty handshake message');

    if (payload[0] !== HANDSHAKE_STATUS_OK) {
      const reason = payload.subarray(1).toString('utf8').replace(/\0+$/, '');
      if (reason === MAC_FAILURE) {
        throw this._fail('The encryption key is wrong. Copy it from the api: encryption: key: line in the ESPHome configuration.', 'wrongKey');
      }
      throw this._fail(`The proxy rejected the connection: ${reason || 'no reason given'}`);
    }

    const message = payload.subarray(1);
    if (message.length < 32) throw this._fail('The proxy sent a handshake message that is too short');

    const remote = message.subarray(0, 32);
    this.ss.mixHash(remote);
    this.ss.mixKey(remote);
    // ee: the shared secret between the two ephemeral keys.
    this.ss.mixKey(x25519.shared(this.ephemeral.privateKey, remote));
    this.ss.decryptAndHash(message.subarray(32));

    const [toServer, toClient] = this.ss.split();
    this._send = new TransportKey(toServer);
    this._receive = new TransportKey(toClient);
    this.state = STATE.READY;
    // The key material is no longer needed.
    this.ss = null;
    this.ephemeral = null;
    return [];
  }

  // API message out: type and length are INSIDE the encrypted part, not outside it.
  encodeMessage(type, payload) {
    if (!this.isReady) throw new Error('The encrypted session is not established yet');
    const head = Buffer.alloc(4);
    head.writeUInt16BE(type, 0);
    head.writeUInt16BE(payload.length, 2);
    return frame(this._send.seal(Buffer.concat([head, payload])));
  }

  decodeMessage(payload) {
    if (!this.isReady) throw new Error('The encrypted session is not established yet');
    const plain = this._receive.open(payload);
    if (plain.length < 4) throw new Error('Encrypted message is too short to hold a header');
    const type = plain.readUInt16BE(0);
    const length = plain.readUInt16BE(2);
    if (length > plain.length - 4) throw new Error('Encrypted message claims more data than it carries');
    return { type, payload: plain.subarray(4, 4 + length) };
  }

  _fail(message, key = 'notAProxy') {
    this.state = STATE.FAILED;
    return problem(key, message);
  }
}

module.exports = {
  NoiseSession,
  parseKey,
  frame,
  FRAME_INDICATOR,
  FRAME_HEADER_SIZE,
  PROTOCOL_NAME,
  // Exported for the tests: they build a responder from the same parts and run a
  // whole handshake against the client.
  SymmetricState,
  TransportKey,
  hkdf,
  x25519,
  HANDSHAKE_STATUS_OK,
};
