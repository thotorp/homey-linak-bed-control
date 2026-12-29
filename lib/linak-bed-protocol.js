'use strict';

const { problem } = require('./messages');

// LINAK TD4 bed protocol over BLE.
//
// Everything here was physically verified against two beds 2026-08-10. See the
// notes below: several of them contradict published documentation, and they took
// time to find.

// Normalised form (without hyphens), which is how ESPHome delivers them. Note the
// control service 99fa0001, not 99fa0000 as the desk app uses.
const LINAK_BED_UUIDS = Object.freeze({
  controlService: '99fa0001338a10248a49009c0215f78a',
  commandCharacteristic: '99fa0002338a10248a49009c0215f78a',
  statusCharacteristic: '99fa0003338a10248a49009c0215f78a',
  dpgService: '99fa0010338a10248a49009c0215f78a',
  dpgCharacteristic: '99fa0011338a10248a49009c0215f78a',
});

// Command codes, all confirmed by physical movement.
//
// IMPORTANT: `ha-adjustable-bed` calls 0x03/0x02 "head up/down". On TD4 they do
// nothing. The upper section is 0x0B/0x0A, "back" in LINAK's terminology.
// The set of codes in that document is right, but the labels are not.
const BED_COMMANDS = Object.freeze({
  legUp: 0x09,
  legDown: 0x08,
  backUp: 0x0b,
  backDown: 0x0a,

  // Combined movements, two motors at once. The whole 0x3x block covers the four
  // combinations, found by a systematic sweep 2026-08-12 and each one confirmed
  // physically.
  bothUp: 0x37,
  bothDown: 0x34,
  sitUp: 0x35,        // legs down + back up
  legRelief: 0x36,    // legs up + back down

  lightOn: 0x92,
  lightOff: 0x93,
  wakeup: 0xfe,
  stop: 0xff,
});

// Movement commands must be repeated; on/off commands are sent once and must NOT
// be followed by stop: 0xFF is a motor command and turns the light off again.
const MOTOR_COMMANDS = Object.freeze([
  'legUp', 'legDown', 'backUp', 'backDown',
  'bothUp', 'bothDown', 'sitUp', 'legRelief',
]);
const REPEAT_INTERVAL_MS = 100;

// NOTE: simultaneous movement cannot be imitated by alternating between two
// single channels. It was tried: interleaving 0x0B and 0x09 every 100 ms gave no
// movement at all, because each new channel command aborts the previous one.
// Combined movement MUST use the codes in 0x3x.

// DPG reference (NOT used in the code): the desk protocol's handshake
// `7f 86 00` + `7f 86 80 01..11` against 99fa0011 was first assumed to unlock the
// command channel. It does not: the writes are acknowledged, the DPG layer
// answers 0b00 to everything, and handle 16 stays locked. It is BLE bonding that
// opens the channel.
//
// Motor observation: the leg motor gives a visible effect after ~4 s, the upper
// one needs ~8 s. A pulse that is too short looks like a wrong command code,
// which derailed the debugging for a whole round.

const isMotorCommand = (name) => MOTOR_COMMANDS.includes(name);

// The command frame is two bytes: [code, 0x00].
function encodeCommand(name) {
  const code = BED_COMMANDS[name];
  if (code === undefined) throw new RangeError(`Unknown LINAK bed command: ${name}`);
  return Buffer.from([code, 0x00]);
}

const normalizeUuid = (value) => String(value || '').toLowerCase().replace(/[^a-f0-9]/g, '');

// The beds advertise as "Bed 5406", the same pattern as the desk's "DESK 4601".
const BED_NAME_PATTERN = /^bed\s+\d+/i;

function isLinakBed(advertisement) {
  const name = String(advertisement && advertisement.localName || '');
  if (BED_NAME_PATTERN.test(name.trim())) return true;
  const uuids = (advertisement && advertisement.serviceUuids) || [];
  return uuids.some((uuid) => normalizeUuid(uuid).startsWith('99fa'));
}

// The beds use random static addresses. Connecting as PUBLIC gives error=256
// followed by error=133, which looks like a range problem but is not.
const ADDRESS_TYPE = Object.freeze({ PUBLIC: 0, RANDOM: 1 });

// LAST RESORT. The bit pattern in the MSB defines the subtype of a *random*
// address; for public addresses the same bits are just part of the OUI and say
// nothing. The Geberit toilet is e.g. 94:A9:…, public, but 0x94 has both of the
// top bits set and would have been guessed as random here.
//
// Use `addressType` from the advertisement when there is one; ESPHome reports it
// explicitly, and it is the only reliable source.
function guessAddressType(mac) {
  const first = String(mac).split(':')[0];
  const msb = parseInt(first, 16);
  if (!Number.isInteger(msb)) throw new TypeError(`Invalid MAC address: ${mac}`);
  return (msb & 0xc0) === 0xc0 ? ADDRESS_TYPE.RANDOM : ADDRESS_TYPE.PUBLIC;
}

// Prefers the advertised type, with guessing only as a fallback.
function resolveAddressType(mac, advertisedType) {
  if (advertisedType === ADDRESS_TYPE.PUBLIC || advertisedType === ADDRESS_TYPE.RANDOM) {
    return advertisedType;
  }
  return guessAddressType(mac);
}

// Finds the handles in the discovered service tree. We look them up instead of
// hardcoding 16/18/22, even though they were the same on both beds: handles are
// not guaranteed stable across firmware versions.
function resolveHandles(services) {
  const find = (serviceUuid, charUuid) => {
    const service = (services || []).find((s) => normalizeUuid(s.uuid) === normalizeUuid(serviceUuid));
    if (!service) return null;
    return (service.characteristics || []).find((c) => normalizeUuid(c.uuid) === normalizeUuid(charUuid)) || null;
  };

  const command = find(LINAK_BED_UUIDS.controlService, LINAK_BED_UUIDS.commandCharacteristic);
  const status = find(LINAK_BED_UUIDS.controlService, LINAK_BED_UUIDS.statusCharacteristic);
  const dpg = find(LINAK_BED_UUIDS.dpgService, LINAK_BED_UUIDS.dpgCharacteristic);

  if (!command) throw problem('notLinak', 'Could not find LINAK command characteristic 99fa0002 — is this a LINAK bed?');

  return {
    commandHandle: command.handle,
    statusHandle: status ? status.handle : null,
    statusCccdHandle: status ? status.cccdHandle : null,
    dpgHandle: dpg ? dpg.handle : null,
    // Included for the measurement tool: to subscribe to the DPG channel the
    // descriptor is needed, and it cannot be assumed to be dpgHandle + 1 on other
    // boxes.
    dpgCccdHandle: dpg ? dpg.cccdHandle : null,
  };
}

// Only what the app and the tests actually use.
module.exports = {
  ADDRESS_TYPE,
  BED_COMMANDS,
  REPEAT_INTERVAL_MS,
  encodeCommand,
  guessAddressType,
  isLinakBed,
  isMotorCommand,
  resolveAddressType,
  resolveHandles,
};
