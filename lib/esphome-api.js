'use strict';

// ESPHome native API client (plaintext) with BLE proxy support.
//
// Built for Homey: no external dependencies, only node:net and node:events.
// Plaintext frame: 0x00 <varint payload_len> <varint msg_type> <payload>
//
// API 1.14 has removed password authentication: ConnectRequest is not answered
// at all. Go straight from HelloResponse to use.

const net = require('node:net');
const { EventEmitter } = require('node:events');
const { NoiseSession, FRAME_INDICATOR } = require('./esphome-noise');
const { problem } = require('./messages');

// Only the message types this app actually uses. The rest of the protocol
// (entities, sensors, GATT read/notify) was inherited from the Geberit app and
// has been removed; see the git/session history if it is needed again.
const MSG = {
  HELLO_REQ: 1, HELLO_RES: 2,
  DISCONNECT_REQ: 5,
  PING_REQ: 7, PING_RES: 8,
  DEVICE_INFO_REQ: 9, DEVICE_INFO_RES: 10,
  // Entities and sensor states. Used for only ONE thing: the WiFi signal of the
  // ESP32, which the proxy reports as an ordinary ESPHome sensor.
  LIST_ENTITIES_REQ: 11, LIST_ENTITIES_SENSOR_RES: 16, LIST_ENTITIES_DONE: 19,
  SUBSCRIBE_STATES_REQ: 20, SENSOR_STATE_RES: 25,
  SUB_BLE_ADV_REQ: 66, BLE_ADV_RES: 67,
  BLE_DEVICE_REQ: 68, BLE_DEVICE_CONN_RES: 69,
  GATT_GET_SERVICES_REQ: 70, GATT_GET_SERVICES_RES: 71, GATT_GET_SERVICES_DONE: 72,
  GATT_READ_REQ: 73, GATT_READ_RES: 74,
  GATT_WRITE_REQ: 75,
  // The status channel on the bed (99fa0003) is readable and can notify. The ESP
  // writes the CCCD itself, so NOTIFY_REQ takes the characteristic's handle, not
  // the descriptor's.
  GATT_READ_DESCRIPTOR_REQ: 76, GATT_WRITE_DESCRIPTOR_REQ: 77,
  GATT_NOTIFY_REQ: 78, GATT_NOTIFY_DATA_RES: 79,
  GATT_ERROR: 82, GATT_WRITE_RES: 83,
  GATT_NOTIFY_RES: 84,
  PAIRING_RES: 85,
  UNPAIRING_RES: 86,
  UNSUB_BLE_ADV_REQ: 87,
  BLE_RAW_ADV_RES: 93,
};

const BLE_REQUEST = {
  CONNECT: 0,
  DISCONNECT: 1,
  PAIR: 2,
  UNPAIR: 3,
  CONNECT_V3_WITH_CACHE: 4,
  CONNECT_V3_WITHOUT_CACHE: 5,
};

const ADDRESS_TYPE_PUBLIC = 0;

// What the ESP answers when a BLE connection came to nothing. The numbers alone
// tell a user nothing: 133 is by far the most common, and it almost always means
// the bed is not in its window, not that something is broken.
const BLE_CONNECT_ERRORS = Object.freeze({
  133: 'The bed did not accept the connection. It only lets a new controller in '
     + 'for about three minutes after a full two-minute power cut, and it accepts '
     + 'one controller at a time — close any phone app connected to the bed.',
  256: 'The bed did not answer on the address type the app expected.',
  8: 'The connection to the bed timed out. It is probably too far from the proxy, '
   + 'or asleep.',
  19: 'The bed closed the connection itself.',
  62: 'The connection to the bed failed to establish. Usually range, or the bed is '
    + 'not in its pairing window.',
});

function bleConnectError(code) {
  const explanation = BLE_CONNECT_ERRORS[code];
  const key = [8, 62, 256].includes(Number(code)) ? 'bedSilent' : 'bedRefused';
  const error = problem(key, explanation
    ? `${explanation} (error ${code})`
    : `The bed refused the Bluetooth connection (error=${code})`);
  // So callers can act on the code instead of reading the text.
  error.bleError = code;
  return error;
}

// --- protobuf primitives -----------------------------------------------------

function encodeVarint(value) {
  let x = BigInt(value);
  if (x < 0n) throw new RangeError('a varint cannot be negative');
  const out = [];
  do {
    let byte = Number(x & 0x7fn);
    x >>= 7n;
    if (x > 0n) byte |= 0x80;
    out.push(byte);
  } while (x > 0n);
  return Buffer.from(out);
}

function decodeVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result, offset: pos };
    shift += 7n;
    if (shift > 70n) throw new Error('varint is too long');
  }
  return null; // incomplete
}

const tag = (field, wire) => encodeVarint((field << 3) | wire);
const pbVarint = (field, value) => Buffer.concat([tag(field, 0), encodeVarint(value)]);
const pbBool = (field, value) => pbVarint(field, value ? 1 : 0);
const pbBytes = (field, data) => {
  const b = Buffer.from(data);
  return Buffer.concat([tag(field, 2), encodeVarint(b.length), b]);
};
const pbString = (field, str) => pbBytes(field, Buffer.from(str, 'utf8'));

// Repeated fields are collected into an array. uint64 is kept as BigInt: BLE
// addresses and 128-bit UUIDs exceed Number.MAX_SAFE_INTEGER.
function decodeFields(buf) {
  const fields = {};
  const put = (no, val) => {
    if (fields[no] === undefined) fields[no] = val;
    else if (Array.isArray(fields[no])) fields[no].push(val);
    else fields[no] = [fields[no], val];
  };

  let pos = 0;
  while (pos < buf.length) {
    const key = decodeVarint(buf, pos);
    if (!key) break;
    pos = key.offset;
    const no = Number(key.value >> 3n);
    const wire = Number(key.value & 7n);

    if (wire === 0) {
      const v = decodeVarint(buf, pos);
      if (!v) break;
      put(no, v.value);
      pos = v.offset;
    } else if (wire === 2) {
      const len = decodeVarint(buf, pos);
      if (!len) break;
      pos = len.offset;
      const n = Number(len.value);
      // A truncated length would give a shorter buffer than the field promises, and it
      // would be read as a valid field further up.
      if (n < 0 || pos + n > buf.length) break;
      put(no, buf.subarray(pos, pos + n));
      pos += n;
    } else if (wire === 5) {
      // read*LE throws RangeError past the end. A shortened field should end the
      // decoding, not break the call: these are bytes from the network.
      if (pos + 4 > buf.length) break;
      put(no, buf.readUInt32LE(pos));
      fields[`${no}_float`] = buf.readFloatLE(pos);
      pos += 4;
    } else if (wire === 1) {
      if (pos + 8 > buf.length) break;
      put(no, buf.readBigUInt64LE(pos));
      pos += 8;
    } else {
      break;
    }
  }
  return fields;
}

const asArray = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

// Every listener sees ALL incoming messages, including the advertisement stream
// where field 1 is a list of messages instead of an address. So check the message
// type first, or BigInt() throws on every single advertisement.
const isReplyFor = (type, fields, address, ...expectedTypes) => {
  if (!expectedTypes.includes(type)) return false;
  return typeof fields[1] === 'bigint' && fields[1] === address;
};
const zigzag = (v) => { const x = BigInt(v); return Number((x >> 1n) ^ -(x & 1n)); };

const macToAddress = (mac) => BigInt('0x' + String(mac).split(':').join(''));
const addressToMac = (addr) =>
  BigInt(addr).toString(16).padStart(12, '0').match(/.{2}/g).join(':').toUpperCase();

// Parses raw BLE advertisement data: a sequence of [length][type][data ...].
// We need the name (0x08/0x09) and the service UUIDs (0x02-0x07) for the driver
// to recognise the device during pairing.
function parseAdvertisementData(buffer) {
  const data = Buffer.from(buffer);
  const serviceUuids = [];
  let localName = '';
  let pos = 0;

  while (pos < data.length) {
    const length = data[pos];
    if (length === 0 || pos + length >= data.length + 1) break;
    const adType = data[pos + 1];
    const body = data.subarray(pos + 2, pos + 1 + length);

    if (adType === 0x08 || adType === 0x09) {
      localName = body.toString('utf8');
    } else if (adType === 0x02 || adType === 0x03) {
      for (let i = 0; i + 1 < body.length; i += 2) {
        // Homey always gives the full 128-bit form, so we expand short UUIDs with the
        // Bluetooth Base UUID. Otherwise the driver's service check misses.
        const short = body.readUInt16LE(i).toString(16).padStart(4, '0');
        serviceUuids.push(`0000${short}00001000800000805f9b34fb`);
      }
    } else if (adType === 0x06 || adType === 0x07) {
      for (let i = 0; i + 15 < body.length; i += 16) {
        // 128-bit UUIDs are little-endian on air.
        serviceUuids.push(Buffer.from(body.subarray(i, i + 16)).reverse().toString('hex'));
      }
    }
    pos += length + 1;
  }

  return { localName, serviceUuids };
}

function formatUuid(parts) {
  const list = asArray(parts);
  if (!list.length) return '';
  const hi = BigInt(list[0]).toString(16).padStart(16, '0');
  const lo = BigInt(list[1] !== undefined ? list[1] : 0).toString(16).padStart(16, '0');
  return hi + lo;
}

// --- client ------------------------------------------------------------------

class EsphomeApiClient extends EventEmitter {
  constructor({
    host, port = 6053, clientInfo = 'homey-linak-bed', log = () => {}, encryptionKey = null,
  } = {}) {
    super();
    if (!host) throw new TypeError('EsphomeApiClient requires a host');
    this.host = host;
    this.port = port;
    this.clientInfo = clientInfo;
    this._log = log;
    // The key is kept, not the session: the key material is valid for one TCP
    // session, so a new connection has to do a completely new handshake.
    this._noiseKey = encryptionKey || null;
    this._noise = null;
    this._noiseReady = null;

    this._socket = null;
    this._rx = Buffer.alloc(0);
    this._waiters = [];
    this._connected = false;
    // A counter, not a boolean: scan() and waitForDevice() can overlap (pairing while
    // a cold command waits), and the subscription must only be released when the LAST
    // user is done. The ESP32 allows only one subscription in total.
    this._advRefs = 0;
    this._bleConnected = new Set();   // BigInt addresses
    this._closing = false;
    // The sensor lookup is valid for one TCP session: the keys are assigned by the
    // ESP and are not valid after a reconnect.
    this._sensors = null;
    this._sensorValues = new Map();
    this._statesSubscribed = false;
  }

  get isConnected() { return this._connected; }

  connect({ timeoutMs = 10000 } = {}) {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      this._socket = socket;

      // Without keepalive a half-open connection (WiFi glitch on the ESP) is only
      // noticed when a write with response hits an 8 s timeout. With keepalive we get
      // 'close' from the OS instead, and the next command connects fresh.
      socket.setKeepAlive(true, 30000);

      const timer = setTimeout(() => {
        socket.destroy();
        reject(problem('proxySilent', `Timed out contacting the Bluetooth proxy at ${this.host}:${this.port}`));
      }, timeoutMs);

      // `on`, not `once`: a socket can fail several times, and an 'error' without a
      // listener throws and takes the whole app with it. Rejecting an already settled
      // promise is a no-op, so repeated calls are safe.
      socket.on('error', (err) => {
        clearTimeout(timer);
        this._failAll(err);
        reject(err);
      });

      socket.on('data', (chunk) => this._onData(chunk));
      socket.on('close', () => {
        this._connected = false;
        this._noise = null;
        this._advRefs = 0;
        this._bleConnected.clear();
        this._sensors = null;
        this._sensorValues.clear();
        this._statesSubscribed = false;
        this._failAll(problem('proxySilent', 'The connection to the Bluetooth proxy was closed'));
        this.emit('close');
      });

      socket.once('connect', async () => {
        try {
          // Encryption must be in place BEFORE HELLO: with Noise even the first message
          // goes inside an encrypted frame.
          if (this._noiseKey) await this._handshake(timeoutMs);
          const hello = await this._request(
            MSG.HELLO_REQ,
            Buffer.concat([pbString(1, this.clientInfo), pbVarint(2, 1), pbVarint(3, 9)]),
            MSG.HELLO_RES,
            timeoutMs,
          );
          clearTimeout(timer);
          this._connected = true;
          const info = {
            apiVersion: `${hello[1]}.${hello[2]}`,
            serverInfo: hello[3] ? hello[3].toString('utf8') : '',
            name: hello[4] ? hello[4].toString('utf8') : '',
          };
          this._log('esphome connected', info);
          resolve(info);
        } catch (err) {
          clearTimeout(timer);
          reject(err);
        }
      });
    });
  }

  // Runs the Noise handshake. The frames come in through _onData, which feeds them
  // to the session and sends the replies it asks for; here we only wait for it to
  // report ready.
  _handshake(timeoutMs) {
    this._noise = new NoiseSession(this._noiseKey);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._noiseReady = null;
        reject(problem('proxySilent', 'The proxy did not finish the encrypted handshake in time'));
      }, timeoutMs);

      this._noiseReady = (error) => {
        clearTimeout(timer);
        this._noiseReady = null;
        if (error) reject(error);
        else resolve();
      };

      for (const out of this._noise.start()) this._socket.write(out);
    });
  }

  async deviceInfo(timeoutMs = 8000) {
    const f = await this._request(MSG.DEVICE_INFO_REQ, Buffer.alloc(0), MSG.DEVICE_INFO_RES, timeoutMs);
    const str = (v) => (v ? v.toString('utf8') : '');
    return {
      name: str(f[2]),
      macAddress: str(f[3]),
      esphomeVersion: str(f[4]),
      compilationTime: str(f[5]),
      model: str(f[6]),
      // Which firmware the board runs, set by the project: block in the yaml. The
      // firmware updater rests on these two: without a project name we do not know that
      // the image on the web page fits the board, and without a version we do not know
      // whether it is newer. A custom build without project: gives empty strings, and
      // that is exactly the signal the updater needs to leave the board alone.
      projectName: str(f[8]),
      projectVersion: str(f[9]),
      friendlyName: str(f[13]),
      bluetoothProxyFeatureFlags: Number(f[15] || 0),
    };
  }

  // The advertisement stream is EXPENSIVE: every BLE device in the house (60+)
  // streams over TCP with decoding and allocations per message, on a Homey with
  // ~5 % free RAM. So the subscription is ONLY open while someone is actually
  // listening: the acquire/release pair below, never permanent.
  _acquireAdvertisements() {
    if (this._advRefs++ === 0) this._send(MSG.SUB_BLE_ADV_REQ, pbVarint(1, 0));
  }

  _releaseAdvertisements() {
    if (this._advRefs > 0 && --this._advRefs === 0 && this._socket && !this._socket.destroyed) {
      this._send(MSG.UNSUB_BLE_ADV_REQ, Buffer.alloc(0));
    }
  }

  // Scans for devices for durationMs and returns everything seen. The name comes in
  // the scan response, not in the advertisement itself, so the same address shows
  // up both with and without a name; the name is kept.
  async scan({ durationMs = 12000 } = {}) {
    const seen = new Map();
    const off = this._collect((type, fields, raw) => {
      for (const entry of this._addressesFromAdvertisement(type, fields, raw)) {
        const previous = seen.get(entry.address);
        if (previous && !entry.localName) {
          previous.rssi = entry.rssi;
          continue;
        }
        seen.set(entry.address, { ...previous, ...entry });
      }
    });

    this._acquireAdvertisements();
    try {
      await new Promise((resolve) => setTimeout(resolve, durationMs));
    } finally {
      off();
      this._releaseAdvertisements();
    }
    return [...seen.values()];
  }

  // Waits for a given address to show up in advertisements. Subscribes itself and
  // releases the subscription again whatever the outcome.
  waitForDevice(mac, { timeoutMs = 15000 } = {}) {
    const target = macToAddress(mac);
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn, value) => {
        if (done) return;
        done = true;
        off();
        clearTimeout(timer);
        this._releaseAdvertisements();
        fn(value);
      };
      const off = this._collect((type, fields, raw) => {
        for (const entry of this._addressesFromAdvertisement(type, fields, raw)) {
          if (entry.address === target) {
            finish(resolve, entry);
            return;
          }
        }
      });
      const timer = setTimeout(() => {
        finish(reject, problem('bedSilent', `The bed ${mac} did not answer within ${timeoutMs} ms`));
      }, timeoutMs);
      this._acquireAdvertisements();
    });
  }

  _addressesFromAdvertisement(type, fields) {
    if (type === MSG.BLE_ADV_RES) {
      if (fields[1] === undefined) return [];
      return [{
        address: BigInt(fields[1]),
        rssi: zigzag(fields[3] || 0),
        addressType: null,   // legacy advertisements do not state it
        localName: fields[2] ? Buffer.from(fields[2]).toString('utf8') : '',
        serviceUuids: asArray(fields[4]).map((u) => Buffer.from(u).toString('utf8')),
      }];
    }
    if (type === MSG.BLE_RAW_ADV_RES) {
      return asArray(fields[1]).map((buf) => {
        const a = decodeFields(buf);
        // Raw advertisements arrive as AD structures and must be parsed here: without
        // name and service UUIDs the driver cannot recognise the device.
        const parsed = a[4] ? parseAdvertisementData(a[4]) : { localName: '', serviceUuids: [] };
        return {
          address: BigInt(a[1] || 0),
          rssi: zigzag(a[2] || 0),
          // Field 3 is the address type. It cannot be derived reliably from the MAC, so
          // this is the only source we can trust when connecting.
          addressType: a[3] === undefined ? null : Number(a[3]),
          localName: parsed.localName,
          serviceUuids: parsed.serviceUuids,
        };
      });
    }
    return [];
  }

  // Lists the ESP's sensors once per TCP session. The key is the only thing that
  // ties a state message to a sensor.
  async _ensureSensorIndex(timeoutMs = 8000) {
    if (this._sensors) return this._sensors;

    const sensors = new Map();
    await new Promise((resolve, reject) => {
      const off = this._collect((type, fields) => {
        if (type === MSG.LIST_ENTITIES_SENSOR_RES) {
          const str = (v) => (v ? Buffer.from(v).toString('utf8') : '');
          sensors.set(Number(fields[2] || 0), {
            objectId: str(fields[1]),
            name: str(fields[3]),
            unit: str(fields[6]),
            deviceClass: str(fields[9]),
          });
          return;
        }
        if (type === MSG.LIST_ENTITIES_DONE) {
          off();
          clearTimeout(timer);
          resolve();
        }
      });
      const timer = setTimeout(() => {
        off();
        reject(problem('proxySilent', 'The Bluetooth proxy did not list its sensors in time'));
      }, timeoutMs);
      this._send(MSG.LIST_ENTITIES_REQ, Buffer.alloc(0));
    });

    this._sensors = sensors;
    return sensors;
  }

  // Finds the key of the first matching sensor. The key is the only thing that ties
  // a state message to a sensor.
  async _sensorKey(matches) {
    const sensors = await this._ensureSensorIndex();
    for (const [key, sensor] of sensors) {
      const alt = `${sensor.objectId} ${sensor.name} ${sensor.deviceClass}`.toLowerCase();
      if (matches(sensor, alt)) return key;
    }
    return null;
  }

  // The value of one sensor. null when the ESP reports it as missing, or when it
  // says nothing within the deadline.
  //
  // There is no "unsubscribe states" in the protocol, so the subscription stays for
  // the lifetime of the TCP session. That is cheap: a few sensors updating once a
  // minute, against the advertisement stream that was tens of thousands of
  // messages.
  _sensorValue(key, timeoutMs) {
    if (!this._statesSubscribed) {
      this._statesSubscribed = true;
      this._send(MSG.SUBSCRIBE_STATES_REQ, Buffer.alloc(0));
    }
    if (this._sensorValues.has(key)) return Promise.resolve(this._sensorValues.get(key));

    // The first time we have to wait for the ESP to send its state.
    return new Promise((resolve) => {
      const off = this._collect((type, fields) => {
        if (type !== MSG.SENSOR_STATE_RES) return;
        if (Number(fields[1] || 0) !== key) return;
        off();
        clearTimeout(timer);
        resolve(Number(fields[3] || 0) === 1 ? null : (fields["2_float"] ?? null));
      });
      const timer = setTimeout(() => {
        off();
        resolve(null);
      }, timeoutMs);
    });
  }

  // The WiFi signal of the ESP32 itself, in dBm. Returns null when the proxy has no
  // such sensor: then it is more correct to show nothing than a number.
  // Firmware 1.5 and later also report the Bluetooth signal of the nearest bed,
  // which is a signal strength too. So a sensor that names itself is believed
  // first, and the device class is only a fallback for the ones that do not,
  // never for a sensor that says it is about Bluetooth.
  async wifiSignal({ timeoutMs = 8000 } = {}) {
    const bluetooth = (alt) => alt.includes("bluetooth") || alt.includes("ble");
    const key = await this._sensorKey((sensor, alt) => alt.includes("wifi"))
      ?? await this._sensorKey((sensor, alt) => sensor.deviceClass === "signal_strength" && !bluetooth(alt));
    return key === null || key === undefined ? null : this._sensorValue(key, timeoutMs);
  }

  // The temperature inside the chip, in degrees. It is well above room temperature
  // and says something about the enclosure and the load, not about the bedroom.
  //
  // Boards running older firmware have no such sensor, and then null is the honest
  // answer. "internal" is part of the search because ESPHome calls the entity
  // internal_temperature when it has not been given a name of its own.
  async chipTemperature({ timeoutMs = 8000 } = {}) {
    const key = await this._sensorKey((sensor, alt) => (
      sensor.deviceClass === "temperature"
      || alt.includes("internal_temperature")
      || (alt.includes("chip") && alt.includes("temp"))
    ));
    return key === null ? null : this._sensorValue(key, timeoutMs);
  }
  // useCache lets the ESP reuse its stored GATT structure instead of a full service
  // discovery on every connection; used when the app already has stored handles.
  // Without cache when the structure is unknown.
  async bleConnect(mac, { addressType = ADDRESS_TYPE_PUBLIC, useCache = false, timeoutMs = 25000 } = {}) {
    const address = macToAddress(mac);
    const payload = Buffer.concat([
      pbVarint(1, address),
      pbVarint(2, useCache ? BLE_REQUEST.CONNECT_V3_WITH_CACHE : BLE_REQUEST.CONNECT_V3_WITHOUT_CACHE),
      pbBool(3, true),
      pbVarint(4, addressType),
    ]);

    return new Promise((resolve, reject) => {
      const off = this._collect((type, fields) => {
        if (!isReplyFor(type, fields, address, MSG.BLE_DEVICE_CONN_RES)) return;
        off();
        clearTimeout(timer);
        if (Number(fields[2] || 0) === 1) {
          this._bleConnected.add(address);
          resolve({ mtu: Number(fields[3] || 0) });
        } else {
          reject(bleConnectError(Number(fields[4] || 0)));
        }
      });
      const timer = setTimeout(() => {
        off();
        reject(problem('bedSilent', `Timed out connecting to the bed after ${timeoutMs} ms`));
      }, timeoutMs);
      this._send(MSG.BLE_DEVICE_REQ, payload);
    });
  }

  // Real BLE bonding. Without it the LINAK bed rejects the status characteristic
  // with ATT error 5 (Insufficient Authentication). Motor commands, on the other
  // hand, work unbonded, so this is only needed when we want to read state. The
  // bond does not survive a disconnect and has to be repeated per session.
  blePair(mac, { timeoutMs = 15000 } = {}) {
    const address = macToAddress(mac);
    return new Promise((resolve, reject) => {
      const off = this._collect((type, fields) => {
        if (!isReplyFor(type, fields, address, MSG.PAIRING_RES)) return;
        off();
        clearTimeout(timer);
        if (Number(fields[2] || 0) === 1) resolve();
        else reject(problem('pairingRefused', `The bed refused Bluetooth pairing (error=${Number(fields[3] || 0)})`));
      });
      const timer = setTimeout(() => {
        off();
        reject(problem('bedSilent', `Timed out pairing with the bed after ${timeoutMs} ms`));
      }, timeoutMs);
      this._send(MSG.BLE_DEVICE_REQ, Buffer.concat([
        pbVarint(1, address),
        pbVarint(2, BLE_REQUEST.PAIR),
      ]));
    });
  }

  // Deletes the bond with the bed from the ESP's own store. The bed normally
  // accepts one bonded controller at a time, and a bond that no longer matches is
  // rejected exactly like a closed pairing window. This only removes this bed,
  // unlike the factory_reset button on the board, which wipes all of NVS.
  bleUnpair(mac, { timeoutMs = 15000 } = {}) {
    const address = macToAddress(mac);
    return new Promise((resolve, reject) => {
      const off = this._collect((type, fields) => {
        if (!isReplyFor(type, fields, address, MSG.UNPAIRING_RES)) return;
        off();
        clearTimeout(timer);
        if (Number(fields[2] || 0) === 1) resolve();
        else reject(problem('forgetFailed', `The proxy could not forget the bed (error=${Number(fields[3] || 0)})`));
      });
      const timer = setTimeout(() => {
        off();
        reject(problem('forgetFailed', `Timed out forgetting the bed after ${timeoutMs} ms`));
      }, timeoutMs);
      this._send(MSG.BLE_DEVICE_REQ, Buffer.concat([
        pbVarint(1, address),
        pbVarint(2, BLE_REQUEST.UNPAIR),
      ]));
    });
  }

  bleDisconnect(mac) {
    const address = macToAddress(mac);
    this._bleConnected.delete(address);
    this._send(MSG.BLE_DEVICE_REQ, Buffer.concat([
      pbVarint(1, address),
      pbVarint(2, BLE_REQUEST.DISCONNECT),
    ]));
  }

  getServices(mac, { timeoutMs = 20000 } = {}) {
    const address = macToAddress(mac);
    return new Promise((resolve, reject) => {
      const services = [];
      const off = this._collect((type, fields) => {
        if (!isReplyFor(type, fields, address,
          MSG.GATT_GET_SERVICES_RES, MSG.GATT_GET_SERVICES_DONE)) return;
        if (type === MSG.GATT_GET_SERVICES_RES) {
          for (const svcBuf of asArray(fields[2])) {
            const s = decodeFields(svcBuf);
            services.push({
              uuid: formatUuid(s[1]),
              handle: Number(s[2] || 0),
              characteristics: asArray(s[3]).map((chBuf) => {
                const c = decodeFields(chBuf);
                const descriptors = asArray(c[4]).map((dBuf) => {
                  const d = decodeFields(dBuf);
                  return { uuid: formatUuid(d[1]), handle: Number(d[2] || 0) };
                });
                // 0x2902 = Client Characteristic Configuration Descriptor.
                const cccd = descriptors.find((d) => d.uuid.includes('2902'));
                return {
                  uuid: formatUuid(c[1]),
                  handle: Number(c[2] || 0),
                  properties: Number(c[3] || 0),
                  descriptors,
                  cccdHandle: cccd ? cccd.handle : null,
                };
              }),
            });
          }
        } else if (type === MSG.GATT_GET_SERVICES_DONE) {
          off();
          clearTimeout(timer);
          resolve(services);
        }
      });
      const timer = setTimeout(() => {
        off();
        reject(problem('bedSilent', 'Timed out reading the services the bed offers'));
      }, timeoutMs);
      this._send(MSG.GATT_GET_SERVICES_REQ, pbVarint(1, address));
    });
  }

  // Builds the finished frame for a GATT write without response. The movement loop
  // sends the same two bytes every 100 ms for up to several minutes, so building
  // the protobuf frame (4x Buffer.concat + a BigInt varint of the address) again
  // each time is wasted. Build once, write with writeRaw().
  buildGattWriteFrame(mac, handle, data) {
    const payload = Buffer.concat([
      pbVarint(1, macToAddress(mac)),
      pbVarint(2, handle),
      pbBool(3, false),
      pbBytes(4, data),
    ]);

    // Encrypted: the frame CANNOT be built in advance. Each frame is sealed with its
    // own counter, and two identical frames on the wire would break the protocol.
    // The recipe is returned instead, and writeRaw seals it per write. The movement
    // loop still saves the protobuf building.
    if (this._noiseKey) return { type: MSG.GATT_WRITE_REQ, payload };

    return Buffer.concat([
      Buffer.from([0x00]),
      encodeVarint(payload.length),
      encodeVarint(MSG.GATT_WRITE_REQ),
      payload,
    ]);
  }

  writeRaw(frame) {
    if (!this._socket || this._socket.destroyed) {
      throw problem('proxySilent', 'Not connected to the Bluetooth proxy');
    }
    if (!Buffer.isBuffer(frame)) {
      if (!this._noise) throw problem('proxySilent', 'The encrypted session is gone; reconnect before writing');
      this._socket.write(this._noise.encodeMessage(frame.type, frame.payload));
      return;
    }
    this._socket.write(frame);
  }

  // withResponse=false gives ATT_WRITE_COMMAND, which ESPHome acknowledges locally
  // whatever the bed thinks, so it is only used after access has been confirmed by
  // a write WITH response.
  gattWrite(mac, handle, data, { withResponse = true, timeoutMs = 8000 } = {}) {
    const address = macToAddress(mac);
    const payload = Buffer.concat([
      pbVarint(1, address),
      pbVarint(2, handle),
      pbBool(3, withResponse),
      pbBytes(4, data),
    ]);

    if (!withResponse) {
      this._send(MSG.GATT_WRITE_REQ, payload);
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const off = this._collect((type, fields) => {
        if (!isReplyFor(type, fields, address, MSG.GATT_WRITE_RES, MSG.GATT_ERROR)) return;
        if (Number(fields[2] || 0) !== handle) return;
        off(); clearTimeout(timer);
        if (type === MSG.GATT_ERROR) reject(this._gattError(fields));
        else resolve();
      });
      const timer = setTimeout(() => {
        off();
        reject(problem('bedSilent', `Timed out sending a command to the bed (handle ${handle})`));
      }, timeoutMs);
      this._send(MSG.GATT_WRITE_REQ, payload);
    });
  }

  // Reads one characteristic. The command channel is write-only; this is for the
  // status channel, which can both be read and notify.
  gattRead(mac, handle, { timeoutMs = 8000 } = {}) {
    const address = macToAddress(mac);
    return new Promise((resolve, reject) => {
      const off = this._collect((type, fields) => {
        if (!isReplyFor(type, fields, address, MSG.GATT_READ_RES, MSG.GATT_ERROR)) return;
        if (Number(fields[2] || 0) !== handle) return;
        off(); clearTimeout(timer);
        if (type === MSG.GATT_ERROR) reject(this._gattError(fields));
        else resolve(Buffer.from(fields[3] || []));
      });
      const timer = setTimeout(() => {
        off();
        reject(problem('bedSilent', `Timed out reading handle ${handle} on the bed`));
      }, timeoutMs);
      this._send(MSG.GATT_READ_REQ, Buffer.concat([pbVarint(1, address), pbVarint(2, handle)]));
    });
  }

  // Turns notifications on or off for one characteristic. Requires a bonded
  // session: without bonding the bed rejects the CCCD write with ATT error 5.
  gattNotify(mac, handle, { enable = true, timeoutMs = 8000 } = {}) {
    const address = macToAddress(mac);
    return new Promise((resolve, reject) => {
      const off = this._collect((type, fields) => {
        if (!isReplyFor(type, fields, address, MSG.GATT_NOTIFY_RES, MSG.GATT_ERROR)) return;
        if (Number(fields[2] || 0) !== handle) return;
        off(); clearTimeout(timer);
        if (type === MSG.GATT_ERROR) reject(this._gattError(fields));
        else resolve();
      });
      const timer = setTimeout(() => {
        off();
        reject(problem('bedSilent', `Timed out subscribing to handle ${handle} on the bed`));
      }, timeoutMs);
      this._send(MSG.GATT_NOTIFY_REQ, Buffer.concat([
        pbVarint(1, address),
        pbVarint(2, handle),
        pbBool(3, enable),
      ]));
    });
  }

  // Reads a descriptor. A message type of its own, distinct from writing and from
  // an ordinary read, but the reply is the same (74). Used to READ the CCCD back:
  // an acknowledged write does not prove the device holds 0x0100, and that very
  // mix-up is the whole reason the notify bug below was possible.
  gattReadDescriptor(mac, handle, { timeoutMs = 8000 } = {}) {
    const address = macToAddress(mac);
    return new Promise((resolve, reject) => {
      const off = this._collect((type, fields) => {
        if (!isReplyFor(type, fields, address, MSG.GATT_READ_RES, MSG.GATT_ERROR)) return;
        if (Number(fields[2] || 0) !== handle) return;
        off(); clearTimeout(timer);
        if (type === MSG.GATT_ERROR) reject(this._gattError(fields));
        else resolve(Buffer.from(fields[3] || []));
      });
      const timer = setTimeout(() => {
        off();
        reject(problem('bedSilent', `Timed out reading descriptor ${handle} on the bed`));
      }, timeoutMs);
      this._send(MSG.GATT_READ_DESCRIPTOR_REQ, Buffer.concat([
        pbVarint(1, address), pbVarint(2, handle),
      ]));
    });
  }

  // Writes a descriptor, in practice always the CCCD (0x2902).
  //
  // This MUST be done in addition to gattNotify. ESPHome's
  // BluetoothGATTNotifyRequest does NOT write the CCCD: it answers with type 84 and
  // looks entirely successful, but only registers the notify callback locally on
  // the ESP32. Without this write the CCCD stays at 0x0000 in the device, and it
  // never sends anything. Confirmed empirically against the Geberit toilet
  // 2026-08-08, and it cost a wrong conclusion about the bed's status channel
  // 2026-10-11 before it was remembered.
  gattWriteDescriptor(mac, handle, data, { timeoutMs = 8000 } = {}) {
    const address = macToAddress(mac);
    const payload = Buffer.concat([
      pbVarint(1, address),
      pbVarint(2, handle),
      pbBytes(3, data),
    ]);

    return new Promise((resolve, reject) => {
      const off = this._collect((type, fields) => {
        if (!isReplyFor(type, fields, address, MSG.GATT_WRITE_RES, MSG.GATT_ERROR)) return;
        if (Number(fields[2] || 0) !== handle) return;
        off(); clearTimeout(timer);
        if (type === MSG.GATT_ERROR) reject(this._gattError(fields));
        else resolve();
      });
      const timer = setTimeout(() => {
        off();
        reject(problem('bedSilent', `Timed out writing descriptor ${handle} on the bed`));
      }, timeoutMs);
      this._send(MSG.GATT_WRITE_DESCRIPTOR_REQ, payload);
    });
  }

  // Listens for notification data from ALL devices and handles. Returns a function
  // that stops listening. The filtering is done by the subscriber.
  onNotify(listener) {
    return this._collect((type, fields) => {
      if (type !== MSG.GATT_NOTIFY_DATA_RES) return;
      if (typeof fields[1] !== 'bigint') return;
      listener({
        mac: addressToMac(fields[1]),
        handle: Number(fields[2] || 0),
        data: Buffer.from(fields[3] || []),
      });
    });
  }

  _gattError(fields) {
    // The ESP sends -1 on local errors (typically a dead BLE link). The field is a
    // varint decoded as BigInt, so without sign decoding -1 becomes
    // 18446744073709552000 (2^64) in the error message the user sees.
    const raw = fields[3];
    const att = typeof raw === 'bigint' ? Number(BigInt.asIntN(64, raw)) : Number(raw || 0);
    const err = problem('bedRejected', `The bed rejected a command (handle ${Number(fields[2] || 0)}, error=${att})`);
    err.code = 'GATT_ERROR';
    err.attError = att;
    return err;
  }

  async close() {
    this._closing = true;
    // The order is critical: BLE down FIRST, then unsubscribe, then TCP. The opposite
    // order tears the BLE link down and leaves the subscription hanging on the ESP32
    // until the ping timeout (~90 s).
    for (const address of [...this._bleConnected]) {
      this.bleDisconnect(addressToMac(address));
    }
    if (this._bleConnected.size) await new Promise((r) => setTimeout(r, 400));
    if (this._advRefs > 0 && this._socket && !this._socket.destroyed) {
      this._advRefs = 0;
      this._send(MSG.UNSUB_BLE_ADV_REQ, Buffer.alloc(0));
    }
    await new Promise((r) => setTimeout(r, 200));
    if (this._socket && !this._socket.destroyed) {
      this._send(MSG.DISCONNECT_REQ, Buffer.alloc(0));
      await new Promise((r) => setTimeout(r, 200));
      this._socket.destroy();
    }
    this._connected = false;
  }

  // --- internal --------------------------------------------------------------

  _send(type, payload) {
    if (!this._socket || this._socket.destroyed) {
      throw problem('proxySilent', 'Not connected to the Bluetooth proxy');
    }
    if (this._noise) {
      this._socket.write(this._noise.encodeMessage(type, payload));
      return;
    }
    this._socket.write(Buffer.concat([
      Buffer.from([0x00]),
      encodeVarint(payload.length),
      encodeVarint(type),
      payload,
    ]));
  }

  _request(type, payload, expectType, timeoutMs) {
    return new Promise((resolve, reject) => {
      const off = this._collect((t, fields) => {
        if (t !== expectType) return;
        off();
        clearTimeout(timer);
        resolve(fields);
      });
      const timer = setTimeout(() => {
        off();
        reject(problem('proxySilent', `The Bluetooth proxy did not reply (message type ${expectType})`));
      }, timeoutMs);
      this._send(type, payload);
    });
  }

  _collect(handler) {
    this._waiters.push(handler);
    return () => {
      const i = this._waiters.indexOf(handler);
      if (i >= 0) this._waiters.splice(i, 1);
    };
  }

  _failAll(error) {
    // Waiters clean themselves up through their timeouts; here we only notify
    // upwards. A planned disconnect is not an error and should not make noise. And
    // emitting 'error' WITHOUT a listener throws, which would take down the whole app
    // from a socket callback, so we check first.
    if (this._closing) return;
    if (this.listenerCount('error') > 0) this.emit('error', error);
    else this._log('esphome error (no listener)', error.message);
  }

  _onData(chunk) {
    this._rx = Buffer.concat([this._rx, chunk]);
    if (this._noiseKey) this._readEncrypted();
    else this._readPlaintext();
  }

  // Encrypted frame: indicator, length in big endian, payload. During the handshake
  // the payload goes to the session, which answers with the frames to send.
  // Afterwards it is an ordinary API message, just sealed.
  _readEncrypted() {
    for (;;) {
      if (this._rx.length < 3) return;
      if (this._rx[0] !== FRAME_INDICATOR) {
        this._noiseFailed(problem('proxyPlain', 'The proxy answered in plaintext. Clear the encryption key in the app settings if the proxy does not use one.'));
        return;
      }

      const length = this._rx.readUInt16BE(1);
      if (this._rx.length < 3 + length) return;
      const payload = this._rx.subarray(3, 3 + length);
      this._rx = this._rx.subarray(3 + length);

      try {
        if (!this._noise || !this._noise.isReady) {
          if (!this._noise) throw new Error('An encrypted frame arrived before the handshake started');
          for (const out of this._noise.readHandshakeFrame(payload)) this._socket.write(out);
          if (this._noise.isReady && this._noiseReady) this._noiseReady(null);
          continue;
        }

        const message = this._noise.decodeMessage(payload);
        let fields;
        try {
          fields = decodeFields(message.payload);
        } catch (err) {
          this._log('esphome decode failed', { type: message.type, error: err.message });
          continue;
        }
        this._dispatch(message.type, fields, message.payload);
      } catch (error) {
        this._noiseFailed(error);
        return;
      }
    }
  }

  // Errors in the encrypted layer must reach whoever was waiting for the
  // connection, with their own text. Otherwise the user would get "the connection
  // was closed", which says nothing about the key being wrong.
  _noiseFailed(error) {
    if (this._noiseReady) this._noiseReady(error);
    else this._failAll(error);
    if (this._socket) this._socket.destroy();
  }

  _readPlaintext() {
    for (;;) {
      if (this._rx.length < 1) return;
      if (this._rx[0] !== 0x00) {
        // Through _failAll: emitting directly without a listener throws from the socket
        // callback.
        const encrypted = this._rx[0] === FRAME_INDICATOR;
        this._failAll(problem(encrypted ? 'proxyEncrypted' : 'notAProxy', encrypted
          ? 'This proxy uses API encryption. Enter its encryption key in the app settings.'
          : 'The Bluetooth proxy answered with something this app does not understand.'));
        this._socket.destroy();
        return;
      }
      const lenV = decodeVarint(this._rx, 1);
      if (!lenV) return;
      const typeV = decodeVarint(this._rx, lenV.offset);
      if (!typeV) return;
      const end = typeV.offset + Number(lenV.value);
      if (this._rx.length < end) return;

      const payload = this._rx.subarray(typeV.offset, end);
      this._rx = this._rx.subarray(end);
      const type = Number(typeV.value);

      let fields;
      try {
        fields = decodeFields(payload);
      } catch (err) {
        this._log('esphome decode failed', { type, error: err.message });
        continue;
      }

      this._dispatch(type, fields, payload);
    }
  }

  _dispatch(type, fields, payload) {
    // Raw insight for debugging message types against real hardware.
    this.emit('message', { type, fields, payload });

    if (type === MSG.PING_REQ) {
      this._send(MSG.PING_RES, Buffer.alloc(0));
      return;
    }

    if (type === MSG.SENSOR_STATE_RES) {
      const key = Number(fields[1] || 0);
      const missing = Number(fields[3] || 0) === 1;
      this._sensorValues.set(key, missing ? null : (fields['2_float'] ?? null));
    }

    if (type === MSG.BLE_DEVICE_CONN_RES && Number(fields[2] || 0) === 0) {
      const address = BigInt(fields[1] || 0);
      if (this._bleConnected.delete(address)) {
        this.emit('bleDisconnected', {
          mac: addressToMac(address),
          error: Number(fields[4] || 0),
        });
      }
    }

    for (const handler of [...this._waiters]) {
      try {
        handler(type, fields, payload);
      } catch (err) {
        this._log('esphome handler failed', err.message);
      }
    }
  }
}

// The wire primitives are exported for the tests: they interpret bytes from the
// network and are where a silent regression does the most damage.
module.exports = {
  EsphomeApiClient,
  addressToMac,
  decodeFields,
  decodeVarint,
  encodeVarint,
  parseAdvertisementData,
};
