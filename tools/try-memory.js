'use strict';

// Measurement tool: does the control box have memory positions, and are the
// published recall codes right?
//
// Background: `ha-adjustable-bed` states six memory slots with the recall codes
// 0x0E, 0x0F, 0x0C, 0x44, 0x83, 0x84. None of them has ever been confirmed
// physically here. The document is also wrong about the labels of the ordinary
// commands (0x03/0x02 is not "head"), so the codes must be tried, not assumed.
//
// On TD5 the memory function belongs to the Advanced box. If the box is
// standard, nothing happens however right the code is, and a negative result then
// says nothing about the codes. That is a property of the test, not a bug.
//
// The STORE codes are NOT tried. They would overwrite what the user has saved
// with the handset, and that is not ours to touch. The recall codes change
// nothing.
//
//   node tools/try-memory.js --host <proxy ip> --mac <AA:BB:CC:DD:EE:FF>
//
// The bed itself says which code is being tried, by blinking the under-bed
// light: one blink before code 1, two before code 2, and so on. That way whoever
// is watching can stand by the bed instead of by the screen.

const { EsphomeApiClient } = require('../lib/esphome-api');
const { ADDRESS_TYPE, BED_COMMANDS, resolveHandles } = require('../lib/linak-bed-protocol');

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) continue;
  const next = process.argv[i + 1];
  args.set(arg.slice(2), next && !next.startsWith('--') ? next : 'true');
}

const host = args.get('host');
const mac = (args.get('mac') || '').toUpperCase();
const port = Number(args.get('port') || 6053);
// The encryption key from `api: encryption: key:`, when the proxy has one. New
// ESPHome setups generate it by default.
const encryptionKey = args.get('key') || '';

const holdSeconds = Number(args.get('hold') || 6);
const leadInSeconds = Number(args.get('leadin') || 20);

if (!host || !mac) {
  console.error('Usage: node tools/try-memory.js --host <proxy ip> --mac <AA:BB:CC:DD:EE:FF>');
  console.error('       [--key <ESPHome api encryption key>] [--hold 6] [--leadin 20]');
  console.error('');
  console.error('Tries the published LINAK memory RECALL codes one by one and lets the bed');
  console.error('announce each one by blinking its light. Nothing is stored or overwritten.');
  process.exit(2);
}

// The order is the one the document states, and the number is how many blinks the
// bed gives before the code is tried.
const RECALL_CODES = [
  { slot: 1, code: 0x0e },
  { slot: 2, code: 0x0f },
  { slot: 3, code: 0x0c },
  { slot: 4, code: 0x44 },
  { slot: 5, code: 0x83 },
  { slot: 6, code: 0x84 },
];

const REPEAT_MS = 100;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const started = Date.now();
const stamp = () => String(((Date.now() - started) / 1000).toFixed(1)).padStart(6, ' ') + ' s';

(async () => {
  const client = new EsphomeApiClient({
    host,
    port,
    encryptionKey: encryptionKey || null,
    clientInfo: 'linak-memory-probe',
    log: () => {},
  });
  client.on('error', (error) => console.error(stamp(), '[error]', error.message));

  const payload = (code) => Buffer.from([code, 0x00]);

  try {
    await client.connect();
    console.log(stamp(), `connected to ${host}:${port}`);

    // Without an active advertisement subscription ESPHome tears the connection down
    // at once. Confirmed with probes against real hardware, and it looks like a range
    // fault when it happens.
    client._acquireAdvertisements();

    // Service discovery can hang if another session holds the bed at that moment.
    // Then it helps to release the link and connect again, instead of giving up the
    // whole run.
    let handles = null;
    for (let attempt = 1; attempt <= 3 && !handles; attempt += 1) {
      try {
        await client.bleConnect(mac, { addressType: ADDRESS_TYPE.RANDOM });
        handles = resolveHandles(await client.getServices(mac, { timeoutMs: 25000 }));
      } catch (error) {
        console.log(stamp(), `attempt ${attempt} failed: ${error.message}`);
        if (attempt === 3) throw error;
        try { client.bleDisconnect(mac); } catch { /* ignored */ }
        await sleep(4000);
      }
    }

    // Bonding unlocks the command channel, and it follows the session, not the
    // device.
    await client.blePair(mac);
    console.log(stamp(), `bed open, command handle ${handles.commandHandle}`);

    const frame = (code) => client.buildGattWriteFrame(mac, handles.commandHandle, payload(code));
    const write = (code) => client.gattWrite(mac, handles.commandHandle, payload(code));

    // Blinks the light. Light commands must NOT be followed by 0xFF: that is a motor
    // command, and it turns the light off again.
    async function blink(times) {
      for (let i = 0; i < times; i += 1) {
        await write(BED_COMMANDS.lightOn);
        await sleep(400);
        await write(BED_COMMANDS.lightOff);
        await sleep(400);
      }
    }

    console.log('');
    console.log(`Go to the bed. The test starts in ${leadInSeconds} seconds.`);
    console.log('The bed blinks its light to announce each code: one blink for the first,');
    console.log('two for the second, and so on. Watch for any movement after the blinks.');
    console.log('');
    await sleep(leadInSeconds * 1000);

    for (const { slot, code } of RECALL_CODES) {
      console.log(stamp(), `slot ${slot}: ${slot} blink(s), then code 0x${code.toString(16)} held for ${holdSeconds} s`);
      await blink(slot);
      await sleep(1500);

      // The first write WITH response: then a rejection surfaces as an ATT error
      // instead of being acknowledged locally by the ESP.
      try {
        await write(code);
      } catch (error) {
        console.log(stamp(), `  rejected: ${error.message}`);
        continue;
      }

      // Recall probably requires the command to be held, as motor commands do.
      const raw = frame(code);
      const until = Date.now() + holdSeconds * 1000;
      while (Date.now() < until) {
        client.writeRaw(raw);
        await sleep(REPEAT_MS);
      }

      // Stop regardless, in case something actually moved.
      await write(BED_COMMANDS.stop).catch(() => {});
      await sleep(2500);
    }

    console.log('');
    console.log(stamp(), 'done. Which blink count, if any, was followed by movement?');
  } catch (error) {
    console.error(stamp(), 'FAILED:', error.message);
    process.exitCode = 1;
  } finally {
    try { client.bleDisconnect(mac); } catch { /* ignored */ }
    try { client._releaseAdvertisements(); } catch { /* ignored */ }
    await client.close().catch(() => {});
  }
})();
