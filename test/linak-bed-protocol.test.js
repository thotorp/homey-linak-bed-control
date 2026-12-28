'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ADDRESS_TYPE,
  BED_COMMANDS,
  encodeCommand,
  guessAddressType,
  isLinakBed,
  isMotorCommand,
  resolveAddressType,
  resolveHandles,
} = require('../lib/linak-bed-protocol');

test('the command frame is two bytes: [code, 0x00]', () => {
  assert.deepEqual([...encodeCommand('legUp')], [0x09, 0x00]);
  assert.deepEqual([...encodeCommand('legDown')], [0x08, 0x00]);
  assert.deepEqual([...encodeCommand('backUp')], [0x0b, 0x00]);
  assert.deepEqual([...encodeCommand('backDown')], [0x0a, 0x00]);
  assert.deepEqual([...encodeCommand('lightOn')], [0x92, 0x00]);
  assert.deepEqual([...encodeCommand('lightOff')], [0x93, 0x00]);
  assert.deepEqual([...encodeCommand('stop')], [0xff, 0x00]);
});

test('an unknown command is rejected instead of sending garbage to the bed', () => {
  assert.throws(() => encodeCommand('headUp'), RangeError);
});

test('0x03 is NOT the head end on TD4: the upper section is 0x0B', () => {
  // The documentation calls 0x03 "head up". Physical testing showed that it does
  // nothing, and that the upper section responds to 0x0B. The test locks the finding.
  assert.equal(BED_COMMANDS.backUp, 0x0b);
  assert.equal(BED_COMMANDS.backDown, 0x0a);
  assert.ok(!('headUp' in BED_COMMANDS));
});

test('the combined movements are separate codes in 0x3x', () => {
  // All four physically verified 2026-08-12. Interleaving single channels was
  // tried first and gave no movement at all: each new channel command
  // cancels the previous one, so combined movement MUST have its own code.
  assert.deepEqual([...encodeCommand('bothDown')], [0x34, 0x00]);
  assert.deepEqual([...encodeCommand('sitUp')], [0x35, 0x00]);
  assert.deepEqual([...encodeCommand('legRelief')], [0x36, 0x00]);
  assert.deepEqual([...encodeCommand('bothUp')], [0x37, 0x00]);
});

test('everything the app can send encodes to a two-byte frame', () => {
  for (const name of Object.keys(BED_COMMANDS)) {
    assert.equal(encodeCommand(name).length, 2, name + ' gave the wrong frame length');
  }
});

test('only motor commands are repeated', () => {
  assert.ok(isMotorCommand('legUp'));
  assert.ok(isMotorCommand('backDown'));
  // Combined movements must also be repeated, or the motors stop at once.
  assert.ok(isMotorCommand('bothUp'));
  assert.ok(isMotorCommand('bothDown'));
  // Light must not be repeated and must not be followed by stop.
  assert.ok(!isMotorCommand('lightOn'));
  assert.ok(!isMotorCommand('stop'));
});

test('the advertised address type wins over guessing', () => {
  // This is the whole point: ESPHome reports the type, and it is authoritative.
  assert.equal(resolveAddressType('94:A9:A8:2D:77:EF', ADDRESS_TYPE.PUBLIC), ADDRESS_TYPE.PUBLIC);
  assert.equal(resolveAddressType('00:11:22:33:44:55', ADDRESS_TYPE.RANDOM), ADDRESS_TYPE.RANDOM);
});

test('without an advertised type we fall back to guessing', () => {
  for (const missing of [null, undefined, 7, 'random']) {
    assert.equal(resolveAddressType('D7:CC:F2:D7:8A:4E', missing), ADDRESS_TYPE.RANDOM);
  }
});

test('the guess is right for the beds, which are random static', () => {
  // 0xD7 and 0xF9 both have the two top bits set: random static.
  assert.equal(guessAddressType('D7:CC:F2:D7:8A:4E'), ADDRESS_TYPE.RANDOM);
  assert.equal(guessAddressType('F9:A0:BE:5F:BF:A6'), ADDRESS_TYPE.RANDOM);
});

test('the guess is deliberately conservative for everything else', () => {
  // The Geberit toilet is 94:A9:…, public, even though the top bit is set.
  // The bit pattern only defines the subtype of RANDOM addresses; for public
  // addresses it is part of the OUI and means nothing.
  assert.equal(guessAddressType('94:A9:A8:2D:77:EF'), ADDRESS_TYPE.PUBLIC);
  assert.equal(guessAddressType('00:11:22:33:44:55'), ADDRESS_TYPE.PUBLIC);
});

test('an invalid MAC gives a clear error', () => {
  assert.throws(() => guessAddressType('not-a-mac'), TypeError);
});

test('beds are recognised by the name pattern Bed NNNN', () => {
  assert.ok(isLinakBed({ localName: 'Bed 5406' }));
  assert.ok(isLinakBed({ localName: 'Bed 9062' }));
  assert.ok(!isLinakBed({ localName: 'DESK 4601' }));
  assert.ok(!isLinakBed({ localName: 'Geberit AC PRO' }));
  assert.ok(!isLinakBed({ localName: '' }));
});

test('beds are also recognised by the 99fa service alone', () => {
  // The beds do not advertise a service UUID, but should a variant do so,
  // it must be caught without depending on the name.
  assert.ok(isLinakBed({ localName: 'Unknown', serviceUuids: ['99fa0001338a10248a49009c0215f78a'] }));
});

const SERVICES = [
  {
    uuid: '99fa0001338a10248a49009c0215f78a',
    handle: 14,
    characteristics: [
      { uuid: '99fa0002338a10248a49009c0215f78a', handle: 16, properties: 0x0c, cccdHandle: null },
      { uuid: '99fa0003338a10248a49009c0215f78a', handle: 18, properties: 0x12, cccdHandle: 19 },
    ],
  },
  {
    uuid: '99fa0010338a10248a49009c0215f78a',
    handle: 20,
    characteristics: [
      { uuid: '99fa0011338a10248a49009c0215f78a', handle: 22, properties: 0x1e, cccdHandle: 23 },
    ],
  },
];

test('handles are looked up from the service tree instead of being hardcoded', () => {
  const handles = resolveHandles(SERVICES);
  assert.equal(handles.commandHandle, 16);
  assert.equal(handles.statusHandle, 18);
  assert.equal(handles.statusCccdHandle, 19);
  assert.equal(handles.dpgHandle, 22);
});

test('UUIDs are matched regardless of hyphens and capital letters', () => {
  const dashed = [{
    uuid: '99FA0001-338A-1024-8A49-009C0215F78A',
    handle: 14,
    characteristics: [
      { uuid: '99FA0002-338A-1024-8A49-009C0215F78A', handle: 16, cccdHandle: null },
    ],
  }];
  assert.equal(resolveHandles(dashed).commandHandle, 16);
});

test('a device without a command characteristic is rejected with an explanatory error', () => {
  assert.throws(() => resolveHandles([]), /99fa0002/);
});
