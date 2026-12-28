'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  EsphomeApiClient,
  encodeVarint,
  decodeVarint,
  decodeFields,
  parseAdvertisementData,
} = require('../lib/esphome-api');

// TCP delivers bytes, not messages. The framing underneath is our own code, and it is
// the only thing standing between a split packet and a command that never answers.
const frame = (type, payload) => Buffer.concat([
  Buffer.from([0x00]),
  encodeVarint(payload.length),
  encodeVarint(type),
  payload,
]);

// The client does not connect here: _onData is fed directly, as if the socket delivered.
function fakeClient() {
  const client = new EsphomeApiClient({ host: '127.0.0.1' });
  const seen = [];
  client.on('message', ({ type, fields }) => seen.push({ type, fields }));
  // PING is answered with _send, which throws without a socket. We do not ping in the tests.
  return { client, seen };
}

test('framing: one message split over several TCP chunks is reassembled', () => {
  const { client, seen } = fakeClient();
  const whole = frame(42, Buffer.from([(1 << 3) | 0, 7]));
  for (const byte of whole) client._onData(Buffer.from([byte]));
  assert.equal(seen.length, 1, 'exactly one message');
  assert.equal(seen[0].type, 42);
  assert.equal(seen[0].fields[1], 7n);
});

test('framing: several messages in one TCP chunk are all read', () => {
  const { client, seen } = fakeClient();
  client._onData(Buffer.concat([
    frame(10, Buffer.from([(1 << 3) | 0, 1])),
    frame(11, Buffer.from([(1 << 3) | 0, 2])),
    frame(12, Buffer.from([(1 << 3) | 0, 3])),
  ]));
  assert.deepEqual(seen.map((m) => m.type), [10, 11, 12]);
});

test('framing: half a message waits for the rest instead of being interpreted', () => {
  const { client, seen } = fakeClient();
  const whole = frame(20, Buffer.from([(1 << 3) | 0, 9]));
  client._onData(whole.subarray(0, whole.length - 1));
  assert.equal(seen.length, 0, 'nothing is passed on before the frame is complete');
  client._onData(whole.subarray(whole.length - 1));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].fields[1], 9n);
});

test('framing: a large payload split in two chunks is interpreted correctly', () => {
  const { client, seen } = fakeClient();
  // 300 bytes -> the length needs two varint bytes, which must also survive being split.
  const body = Buffer.concat([Buffer.from([(1 << 3) | 2]), encodeVarint(300), Buffer.alloc(300, 0x41)]);
  const whole = frame(30, body);
  client._onData(whole.subarray(0, 2));
  client._onData(whole.subarray(2));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].fields[1].length, 300);
});

// The wire primitives interpret bytes from the network: a silent regression here gives
// errors that look like hardware problems. So they are tested explicitly.

test('varint round-trips over the whole value range we use', () => {
  const values = [0n, 1n, 127n, 128n, 300n, 65535n, 2n ** 31n, 0xD7CCF2D78A4En];
  for (const value of values) {
    const encoded = encodeVarint(value);
    const decoded = decodeVarint(encoded, 0);
    assert.equal(decoded.value, value, `value ${value}`);
    assert.equal(decoded.offset, encoded.length, `offset for ${value}`);
  }
});

test('varint: a 48-bit BLE address survives without loss of precision', () => {
  // The address of Bed 5406. Number would have lost precision above 2^53.
  const address = 0xD7CCF2D78A4En;
  assert.equal(decodeVarint(encodeVarint(address), 0).value, address);
});

test('decodeVarint on an incomplete buffer gives null, not a throw', () => {
  // Half a varint (continuation bit set, no next byte): happens in the middle of a
  // TCP stream and must mean "wait for more data".
  assert.equal(decodeVarint(Buffer.from([0x80]), 0), null);
});

test('decodeFields handles varint, bytes and fixed32 fields', () => {
  const buf = Buffer.concat([
    Buffer.from([(1 << 3) | 0, 5]),                       // field 1, varint 5
    Buffer.from([(2 << 3) | 2, 3]), Buffer.from('abc'),   // field 2, bytes 'abc'
    Buffer.from([(3 << 3) | 5, 0x2a, 0, 0, 0]),           // field 3, fixed32 42
  ]);
  const fields = decodeFields(buf);
  assert.equal(fields[1], 5n);
  assert.equal(fields[2].toString('utf8'), 'abc');
  assert.equal(fields[3], 42);
});

test('repeated fields are collected in an array', () => {
  const item = (text) => Buffer.concat([
    Buffer.from([(1 << 3) | 2, text.length]), Buffer.from(text),
  ]);
  const fields = decodeFields(Buffer.concat([item('ab'), item('cd'), item('ef')]));
  assert.ok(Array.isArray(fields[1]));
  assert.deepEqual(fields[1].map((b) => b.toString('utf8')), ['ab', 'cd', 'ef']);
});

// TCP is a byte stream. A frame can arrive truncated, and a length field can lie.
// Neither may throw out of the decoder: then a single odd packet from the
// proxy would take down the command that was waiting for an answer.

test('decodeFields stops cleanly on a truncated fixed32', () => {
  // Field 3, wire 5, but only two of four bytes came along.
  const buf = Buffer.from([(1 << 3) | 0, 5, (3 << 3) | 5, 0x2a, 0x00]);
  const fields = decodeFields(buf);
  assert.equal(fields[1], 5n, 'the field before the truncated one must be included');
  assert.equal(fields[3], undefined, 'the truncated field must not show up');
});

test('decodeFields stops cleanly on a truncated fixed64', () => {
  const buf = Buffer.from([(1 << 3) | 0, 7, (2 << 3) | 1, 0x01, 0x02, 0x03]);
  const fields = decodeFields(buf);
  assert.equal(fields[1], 7n);
  assert.equal(fields[2], undefined);
});

test('decodeFields does not accept a length field that points past the buffer', () => {
  // Field 2 promises 200 bytes, but the buffer has three. Without a bounds check a
  // shorter buffer was delivered as if it were complete.
  const buf = Buffer.concat([
    Buffer.from([(1 << 3) | 0, 9]),
    Buffer.from([(2 << 3) | 2, 200]), Buffer.from('abc'),
  ]);
  const fields = decodeFields(buf);
  assert.equal(fields[1], 9n);
  assert.equal(fields[2], undefined);
});

test('decodeFields does not throw on arbitrary garbage', () => {
  for (let byte = 0; byte < 256; byte++) {
    assert.doesNotThrow(() => decodeFields(Buffer.from([byte, byte, byte])));
  }
});

test('parseAdvertisementData reads name, 16-bit and 128-bit services', () => {
  // The way the beds actually advertise: flag structure + name in the scan response,
  // plus constructed service fields to cover both UUID lengths.
  const uuid128le = Buffer.from('8af715029c00498a2410a338010 0fa99'.replace(/ /g, ''), 'hex').reverse();
  const ad = Buffer.concat([
    Buffer.from([0x02, 0x01, 0x04]),                       // Flags: BR/EDR not supported
    Buffer.from([0x09, 0x09]), Buffer.from('Bed 5406'),    // Complete name
    Buffer.from([0x03, 0x03, 0x0f, 0x18]),                 // 16-bit service 0x180f
    Buffer.concat([Buffer.from([0x11, 0x07]), Buffer.from(uuid128le).reverse()]),  // 128-bit
  ]);
  const parsed = parseAdvertisementData(ad);
  assert.equal(parsed.localName, 'Bed 5406');
  // 16-bit ones are expanded with the Bluetooth Base UUID, the way Homey reports them.
  assert.ok(parsed.serviceUuids.includes('0000180f00001000800000805f9b34fb'));
  assert.equal(parsed.serviceUuids.length, 2);
});

test('parseAdvertisementData tolerates garbage without throwing', () => {
  // A length byte that points past the buffer: occurs with truncated packets.
  const parsed = parseAdvertisementData(Buffer.from([0x1f, 0x09, 0x41]));
  assert.equal(parsed.localName, '');
  assert.deepEqual(parsed.serviceUuids, []);
});
// The status channel on the bed: reads and notifications. The message numbers (73/74
// for read, 78/79/84 for notify) and the field numbers are taken from ESPHome's own
// api_pb2, and a silent mix-up here would give a subscription that pretends to be
// in place while nothing comes through.
const ADDRESS = 0xD7CCF2D78A4En;
const MAC = 'D7:CC:F2:D7:8A:4E';

// Picks the payload out of a frame the client has written to the socket.
function unframe(buf) {
  const len = decodeVarint(buf, 1);
  const type = decodeVarint(buf, len.offset);
  return { type: Number(type.value), fields: decodeFields(buf.subarray(type.offset)) };
}

function wiredClient() {
  const { client, seen } = fakeClient();
  const writes = [];
  client._socket = { destroyed: false, write: (buf) => writes.push(buf) };
  return { client, seen, writes };
}

test('gattNotify sends address, handle and enable, and waits for the acknowledgement', async () => {
  const { client, writes } = wiredClient();

  const pending = client.gattNotify(MAC, 18, { enable: true });
  assert.equal(writes.length, 1);
  const sent = unframe(writes[0]);
  assert.equal(sent.type, 78);
  assert.equal(sent.fields[1], ADDRESS);
  assert.equal(Number(sent.fields[2]), 18);
  assert.equal(Number(sent.fields[3]), 1);

  // The acknowledgement is type 84 with the same address and handle.
  client._onData(frame(84, Buffer.concat([
    Buffer.from([(1 << 3) | 0]), encodeVarint(ADDRESS),
    Buffer.from([(2 << 3) | 0]), encodeVarint(18),
  ])));
  await pending;
});

test('gattNotify rejects when the bed answers with a GATT error', async () => {
  const { client } = wiredClient();
  const pending = client.gattNotify(MAC, 18);

  // Type 82 with ATT error 5: the channel is locked because the session is not bonded.
  client._onData(frame(82, Buffer.concat([
    Buffer.from([(1 << 3) | 0]), encodeVarint(ADDRESS),
    Buffer.from([(2 << 3) | 0]), encodeVarint(18),
    Buffer.from([(3 << 3) | 0]), encodeVarint(5),
  ])));

  await assert.rejects(pending, (error) => error.attError === 5);
});

test('onNotify decodes notification data and filters out everything else', () => {
  const { client } = wiredClient();
  const got = [];
  const off = client.onNotify((frame_) => got.push(frame_));

  const notifyFrame = (handle, bytes) => frame(79, Buffer.concat([
    Buffer.from([(1 << 3) | 0]), encodeVarint(ADDRESS),
    Buffer.from([(2 << 3) | 0]), encodeVarint(handle),
    Buffer.from([(3 << 3) | 2]), encodeVarint(bytes.length), Buffer.from(bytes),
  ]));

  client._onData(notifyFrame(18, [0x0b, 0x00, 0x2c, 0x01]));
  // The write acknowledgement (83) has the same address and handle, and must not count
  // as notification data.
  client._onData(frame(83, Buffer.concat([
    Buffer.from([(1 << 3) | 0]), encodeVarint(ADDRESS),
    Buffer.from([(2 << 3) | 0]), encodeVarint(18),
  ])));

  assert.equal(got.length, 1);
  assert.equal(got[0].mac, MAC);
  assert.equal(got[0].handle, 18);
  assert.deepEqual([...got[0].data], [0x0b, 0x00, 0x2c, 0x01]);

  off();
  client._onData(notifyFrame(18, [0x01]));
  assert.equal(got.length, 1, 'an unsubscribed listener must not get more');
});

test('gattRead gives the bytes from the response, even when they are empty', async () => {
  const { client, writes } = wiredClient();

  const pending = client.gattRead(MAC, 18);
  assert.equal(unframe(writes[0]).type, 73);

  // This is how the bed actually answered: the field exists but has zero bytes.
  client._onData(frame(74, Buffer.concat([
    Buffer.from([(1 << 3) | 0]), encodeVarint(ADDRESS),
    Buffer.from([(2 << 3) | 0]), encodeVarint(18),
  ])));

  const value = await pending;
  assert.equal(value.length, 0);
});
