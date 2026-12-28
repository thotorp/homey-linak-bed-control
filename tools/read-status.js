'use strict';

// Measurement tool: what does the status channel 99fa0003 on a LINAK bed say?
//
// The app has always looked up handles for that channel and never used them. So
// it only knows what it has sent itself, never what the bed does. What the
// channel contains on TD5 is unknown: ha-adjustable-bed describes separate
// position characteristics (99fa0025 to 99fa0028) that do NOT exist on this bed,
// so this is the only candidate for position data.
//
// The tool is run from a PC, straight against the ESP32. No Homey involved. The
// output is in English, since it is sent to users reporting on control boxes
// other than ours.
//
//   node tools/read-status.js --host <proxy ip> --mac <AA:BB:CC:DD:EE:FF>
//
// While it runs it keeps the BLE session open, and then the bed's own remote is
// locked out. So the whole run is under half a minute, and Ctrl+C releases the
// session cleanly.

const { BedProxy } = require('../lib/bed-proxy');
const { ADDRESS_TYPE } = require('../lib/linak-bed-protocol');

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

const command = args.get('command') || 'backUp';
const moveSeconds = Number(args.get('seconds') || 6);
const idleSeconds = Number(args.get('idle') || 3);
// Custom channels as handle:cccd, comma separated. With nothing given we use the
// status channel as service discovery found it. The CCCD MUST be included:
// ESPHome does not write it itself, and without it the bed never sends a
// notification however nicely the notify request is acknowledged.
const channels = (args.get('channels') || '').split(',').filter(Boolean).map((pair) => {
  const [handle, cccd] = pair.split(':').map(Number);
  return { handle, cccd };
});
// LINAK's desks do not stream status until they have been given 0xFE. Has to be
// ruled out.
const wakeup = args.get('wakeup') === 'true';
// The app's own log is noise for whoever runs the tool, so it is off unless
// asked for.
const verbose = args.get('verbose') === 'true';

if (!host || !mac) {
  console.error('Usage: node tools/read-status.js --host <proxy ip> --mac <AA:BB:CC:DD:EE:FF>');
  console.error('       [--key <ESPHome api encryption key>] [--channels 18:19,22:23] [--wakeup]');
  console.error('       [--verbose]');
  console.error('       [--command backUp] [--seconds 6] [--idle 3]');
  console.error('');
  console.error('Connects to the bed through an ESPHome Bluetooth proxy, subscribes to its');
  console.error('status channel, and prints every notification it sends while a motor runs.');
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const started = Date.now();
const stamp = () => String(Date.now() - started).padStart(6, ' ') + ' ms';

// Every interpretation is printed next to the raw data. We do not know the
// format, so the guesses stand side by side: one notification says nothing, but
// one every 100 ms during a movement quickly reveals which column is position.
function describe(buf) {
  const hex = buf.toString('hex').replace(/(..)/g, '$1 ').trim();
  const bytes = [...buf].join(' ');
  const words = [];
  for (let i = 0; i + 1 < buf.length; i += 2) words.push(buf.readUInt16LE(i));
  return `len=${buf.length}  hex=[${hex}]  bytes=[${bytes}]  uint16le=[${words.join(' ')}]`;
}

// The GATT properties as a bit mask, as they are in the BLE specification.
// Without them a handle is just a number: the props say whether the channel can
// be written, read or notify.
function properties(bits) {
  const names = [];
  if (bits & 0x02) names.push('read');
  if (bits & 0x04) names.push('write-no-response');
  if (bits & 0x08) names.push('write');
  if (bits & 0x10) names.push('notify');
  if (bits & 0x20) names.push('indicate');
  return names.length ? names.join(', ') : 'none';
}

let frames = 0;

(async () => {
  const proxy = new BedProxy({
    host,
    port,
    encryptionKey: encryptionKey || null,
    log: (...parts) => { if (verbose) console.log(stamp(), '[proxy]', ...parts); },
  });
  proxy.on('error', (error) => console.error(stamp(), '[proxy error]', error.message));

  // The session must be released however this ends, or the remote stays dead until
  // the ESP's own timeout.
  let stopWatching = null;
  const shutdown = async () => {
    if (stopWatching) { await stopWatching().catch(() => {}); stopWatching = null; }
    await proxy.destroy().catch(() => {});
  };
  process.on('SIGINT', async () => {
    console.log('\nInterrupted, releasing the connection ...');
    await shutdown();
    process.exit(130);
  });

  try {
    console.log(stamp(), `connecting to ${host}:${port}`
      + `${encryptionKey ? ' (encrypted)' : ''}, bed ${mac}`);

    // The address type is known: the beds use random static. So we need not wait for
    // an advertisement first.
    const options = { addressType: ADDRESS_TYPE.RANDOM, lingerMs: 60000 };

    // The probe connects, bonds and releases again. It gives us handles without
    // touching a motor, and they are the first thing a different control box has to
    // show.
    // The whole tree first. This is what a user with a different control box should
    // send back, and there is no point asking for it if the tool only shows what we
    // already knew.
    const services = await proxy.listServices(mac, options);
    console.log(stamp(), `GATT TREE (${services.length} services)`);
    for (const service of services) {
      console.log(`         service ${service.uuid}  (handle ${service.handle})`);
      for (const ch of service.characteristics || []) {
        const cccd = ch.cccdHandle ? `  CCCD ${ch.cccdHandle}` : '';
        console.log(`           ${ch.uuid}  handle ${ch.handle}`
          + `  [${properties(ch.properties)}]${cccd}`);
      }
    }
    console.log('');

    const probed = await proxy.probe(mac, options);
    const h = probed.handles || {};
    console.log(stamp(), 'THE ONES THIS APP USES');
    console.log(`         command  99fa0002 = ${h.commandHandle}`);
    console.log(`         status   99fa0003 = ${h.statusHandle} (CCCD ${h.statusCccdHandle})`);
    console.log(`         dpg      99fa0011 = ${h.dpgHandle} (CCCD ${h.dpgCccdHandle})`);
    console.log(`         signal   ${probed.rssi === null ? 'not measured' : probed.rssi + ' dBm'}`);

    // Read first. The channel is readable after bonding, and a one-off value already
    // tells whether the field is static or follows the bed.
    try {
      const value = await proxy.readStatus(mac, options);
      console.log(stamp(), 'READ     ', describe(value));
    } catch (error) {
      console.log(stamp(), 'READ failed:', error.message);
    }

    stopWatching = await proxy.watchStatus(mac, (data, handle) => {
      frames += 1;
      console.log(stamp(), `NOTIFY h${handle}`, describe(data));
    }, {
      ...options,
      channels,
      wakeup,
      // The CCCD value read back is the proof that the subscription is real. ESPHome
      // acknowledges the notify request regardless, so without this a dead
      // subscription looks exactly like a live one.
      onSubscribed: ({ handle, cccd, cccdValue }) => {
        console.log(stamp(), `SUBSCRIBED handle ${handle}, CCCD ${cccd} now reads ${cccdValue}`
          + `${cccdValue === '0100' ? ' (notifications enabled)' : ' (NOT enabled)'}`);
      },
    });

    console.log(stamp(), `subscribed${wakeup ? ' (wake command sent)' : ''}, `
      + `${idleSeconds} s idle first, to see whether the bed reports on its own`);
    await sleep(idleSeconds * 1000);
    const idleFrames = frames;

    console.log(stamp(), `running ${command} for ${moveSeconds} s`);
    await proxy.sendCommand(mac, command, { ...options, durationSeconds: moveSeconds });
    const moveFrames = frames - idleFrames;

    console.log(stamp(), `movement done, ${idleSeconds} s idle again`);
    await sleep(idleSeconds * 1000);

    console.log();
    console.log(`Notifications while idle   : ${idleFrames}`);
    console.log(`Notifications while moving : ${moveFrames}`);
    console.log(`Notifications after moving : ${frames - idleFrames - moveFrames}`);
    if (!frames) {
      console.log('Nothing at all. The channel exists, but this control box never reports.');
    }
  } catch (error) {
    console.error(stamp(), 'FAILED:', error.message);
    process.exitCode = 1;
  } finally {
    await shutdown();
  }
})();
