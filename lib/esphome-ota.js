'use strict';

// Sender et firmwarebilde til en ESPHome-node over WiFi: klientsiden av ESPHomes
// eget OTA-protokoll (ota: - platform: esphome, TCP-port 3232), slik
// esphome/espota2.py snakker den.
//
// Noden skriver bildet til den ledige app-partisjonen sin, sjekker MD5-en og
// starter først da fra den. En opplasting som brekker lar firmwaren som kjører
// stå urørt.
//
// Kun den enkle varianten snakkes: uten passord, uten kryptering, uten
// komprimering (en ESP32 tar ingen). En node som ber om et av de to første er
// noens eget bygg, og svaret blir koden OTA_LOCKED. Feilene bærer en kode;
// lib/firmware-update.js gir dem ord:
//   OTA_LOCKED      noden vil ha passord eller kryptert forbindelse
//   OTA_CONNECT     ingenting svarte på porten
//   OTA_LOST        forbindelsen falt eller ble stille før bildet var fullt
//   OTA_UNCERTAIN   det samme etter siste byte: noden kan ha tatt bildet
//   OTA_REFUSED     noden sa nei; status har svaret dens

const net = require('node:net');
const crypto = require('node:crypto');

const OTA_PORT = 3232;
const MAGIC = Buffer.from([0x6c, 0x26, 0xf7, 0x5c, 0x45]);
const BLOCK_BYTES = 8192;
// Forstår et SHA256-passordspørsmål. Ikke den utvidede protokollen: uten det
// flagget svarer alle versjoner av firmwaren på den første sin form.
const FEATURES = 0x02;

const ANSWER = {
  OK: 0x00,
  REQUEST_AUTH: 0x01,
  REQUEST_SHA256_AUTH: 0x02,
  HEADER_OK: 0x40,
  AUTH_OK: 0x41,
  PREPARE_OK: 0x42,
  MD5_OK: 0x43,
  RECEIVE_OK: 0x44,
  END_OK: 0x45,
  SUPPORTS_COMPRESSION: 0x46,
  CHUNK_OK: 0x47,
};
const ERROR_FROM = 0x80;
const ERROR_ENCRYPTION_REQUIRED = 0x94;

const coded = (message, code, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/**
 * Sender `image` (en Buffer) til noden. onProgress(andel) etter hvert som noden
 * bekrefter delene. Innfris når noden har sagt at den tar bildet og starter på nytt.
 * timeoutMs: hvor lenge noden får være stille mens den skriver til flashen sin.
 */
function sendFirmware({
  host, port = OTA_PORT, image, onProgress = () => {}, connectMs = 10000, timeoutMs = 60000,
}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let received = Buffer.alloc(0);
    let waiting = null;
    let done = false;
    let connected = false;
    let complete = false; // hele bildet er levert til socketen

    const finish = (error) => {
      if (done) return;
      done = true;
      clearTimeout(connectTimer);
      socket.destroy();
      if (waiting) { const { fail } = waiting; waiting = null; fail(error || coded('closed', 'OTA_LOST')); }
      if (error) reject(error); else resolve();
    };
    const lost = (why) => coded(why, !connected ? 'OTA_CONNECT' : (complete ? 'OTA_UNCERTAIN' : 'OTA_LOST'));
    const connectTimer = setTimeout(() => finish(lost(`no answer from ${host}:${port}`)), connectMs);

    const deliver = () => {
      if (!waiting || !received.length) return;
      // Én feilbyte er et helt svar, uansett hva det ble ventet på.
      const need = received[0] >= ERROR_FROM ? 1 : waiting.bytes;
      if (received.length < need) return;
      const { settle, timer } = waiting;
      clearTimeout(timer);
      waiting = null;
      const answer = received.subarray(0, need);
      received = received.subarray(need);
      settle(answer);
    };

    const read = (bytes, ms = timeoutMs) => new Promise((settle, fail) => {
      if (done) { fail(coded('closed', 'OTA_LOST')); return; }
      const timer = setTimeout(() => finish(lost('the node went silent')), ms);
      waiting = { bytes, settle, timer, fail: (error) => { clearTimeout(timer); fail(error); } };
      deliver();
    });

    const expect = async (what, allowed, bytes = 1) => {
      const answer = await read(bytes);
      if (allowed.includes(answer[0])) return answer;
      const locked = [ANSWER.REQUEST_AUTH, ANSWER.REQUEST_SHA256_AUTH, ERROR_ENCRYPTION_REQUIRED].includes(answer[0]);
      throw coded(`${what}: the node answered 0x${answer[0].toString(16).padStart(2, '0')}`, locked ? 'OTA_LOCKED' : 'OTA_REFUSED', { status: answer[0] });
    };

    const run = async () => {
      socket.setNoDelay(true);
      socket.write(MAGIC);
      const version = (await expect('hello', [ANSWER.OK], 2))[1];
      if (version !== 1 && version !== 2) throw coded(`unknown OTA version ${version}`, 'OTA_REFUSED', { status: version });
      socket.write(Buffer.from([FEATURES]));
      await expect('features', [ANSWER.HEADER_OK, ANSWER.SUPPORTS_COMPRESSION]);
      await expect('password', [ANSWER.AUTH_OK]);

      const size = Buffer.alloc(4);
      size.writeUInt32BE(image.length);
      socket.write(size);
      await expect('size', [ANSWER.PREPARE_OK]);
      socket.write(crypto.createHash('md5').update(image).digest('hex'));
      await expect('checksum', [ANSWER.MD5_OK]);

      for (let offset = 0; offset < image.length; offset += BLOCK_BYTES) {
        const block = image.subarray(offset, offset + BLOCK_BYTES);
        const sent = offset + block.length;
        if (sent >= image.length) complete = true;
        if (!socket.write(block)) await new Promise((next) => { socket.once('drain', next); socket.once('close', next); });
        if (version >= 2) await expect('data', [ANSWER.CHUNK_OK]);
        if (done) return;
        onProgress(sent / image.length);
      }
      await expect('received', [ANSWER.RECEIVE_OK]);
      await expect('update', [ANSWER.END_OK]);
      // Noden venter et øyeblikk på denne og starter på nytt med eller uten den.
      await new Promise((next) => { socket.write(Buffer.from([ANSWER.OK]), () => next()); });
      finish();
    };

    socket.once('connect', () => {
      connected = true;
      clearTimeout(connectTimer);
      run().catch(finish);
    });
    socket.on('data', (chunk) => { received = Buffer.concat([received, chunk]); deliver(); });
    socket.on('error', (error) => finish(lost(error.message)));
    socket.on('close', () => finish(lost('the node closed the connection')));
  });
}

module.exports = { sendFirmware, OTA_PORT, ANSWER, MAGIC };
