'use strict';

// One shared ESPHome connection for the whole app, with BLE per bed.
//
// The BLE session can linger open for a while after the last command (lingerMs).
// That makes the following presses almost instant, since connecting and bonding
// cost ~1.5 s. The price is that the physical remote is locked out for as long as
// we hold the connection (confirmed empirically: the control box accepts one
// client at a time). The linger is therefore a per-bed setting, where 0 =
// disconnect at once.

const { EventEmitter } = require('node:events');
const { EsphomeApiClient, addressToMac } = require('./esphome-api');
const {
  ADDRESS_TYPE,
  encodeCommand,
  isMotorCommand,
  REPEAT_INTERVAL_MS,
  resolveAddressType,
  resolveHandles,
} = require('./linak-bed-protocol');
const { problem } = require('./messages');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class BedProxy extends EventEmitter {
  // `createClient` can be overridden in tests with a fake client, which is the only
  // reason it is a parameter.
  constructor({
    host, port = 6053, log = () => {}, createClient = null, encryptionKey = null,
  } = {}) {
    super();
    this.host = host;
    this.port = port;
    // An empty key means an unencrypted API. It is passed on to every client, because
    // the key material is only valid for one TCP session.
    this.encryptionKey = encryptionKey || null;
    this._log = log;
    this._createClient = createClient
      || ((options) => new EsphomeApiClient(options));
    this._client = null;
    this._connecting = null;
    this._handles = new Map();   // mac -> { commandHandle, ... } (per TCP session)
    // The raw tree from service discovery. The ESP does NOT answer a new getServices
    // on a session that has already been discovered, it just stays silent until we
    // time out, so the answer is kept the first time.
    this._services = new Map();  // mac -> [ { uuid, handle, characteristics } ]
    this._queues = new Map();    // mac -> Promise chain
    this._running = new Map();   // mac -> { cancelled } for a movement in progress
    this._live = new Map();      // mac -> { client, lingerTimer } for an open BLE session
    this._latest = new Map();    // mac -> ticket number of the latest movement press
  }

  // The queue is PER BED, not global. Two commands to the same bed must queue,
  // since they share one BLE connection, but two different beds must be able to run
  // at the same time, or "both beds" would be one after the other. The proxy has
  // connection_slots: 2, so there is room for it.
  _serialize(key, task) {
    const previous = this._queues.get(key) || Promise.resolve();
    const run = previous.then(task, task);
    this._queues.set(key, run.catch(() => {}));
    return run;
  }

  async _ensureClient() {
    if (this._client && this._client.isConnected) return this._client;
    if (this._connecting) return this._connecting;

    this._connecting = (async () => {
      const client = this._createClient({
        host: this.host,
        port: this.port,
        clientInfo: 'homey-linak-bed',
        log: this._log,
        encryptionKey: this.encryptionKey,
      });

      client.on('close', () => {
        if (this._client === client) {
          this._client = null;
          this._handles.clear();   // handles in this cache are only valid for the TCP session
          this._services.clear();
          for (const mac of [...this._live.keys()]) this._dropLive(mac);
        }
      });
      client.on('error', (error) => this.emit('error', error));

      // The bed (or radio conditions) can drop the BLE link without us asking. The
      // linger session is then dead and the next command has to reconnect; without this
      // cleanup we would be writing blind to a closed link.
      client.on('bleDisconnected', ({ mac }) => {
        if (this._live.has(mac)) {
          this._log('the BLE session dropped', { mac });
          this._dropLive(mac);
          // The session held an advertisement subscription: release it, or the stream
          // stays on until the next command happens to clean up.
          try { client._releaseAdvertisements(); } catch { /* ignored */ }
        }
      });

      // NOTE: no permanent advertisement subscription. The stream (every BLE device in
      // the house) cost CPU around the clock. But it MUST be on while a BLE session is
      // alive (see _openBed), so the subscription follows the sessions, plus
      // scan()/waitForDevice() while they run.
      await client.connect();
      this._client = client;
      return client;
    })();

    try {
      return await this._connecting;
    } finally {
      this._connecting = null;
    }
  }

  _dropLive(mac) {
    const live = this._live.get(mac);
    if (!live) return;
    if (live.lingerTimer) clearTimeout(live.lingerTimer);
    this._live.delete(mac);
  }

  // Disconnects BLE now, or after lingerMs. Called after every command.
  _scheduleRelease(mac, lingerMs) {
    const live = this._live.get(mac);
    if (!live) return;
    if (live.lingerTimer) clearTimeout(live.lingerTimer);

    if (lingerMs > 0) {
      live.lingerTimer = setTimeout(() => this._release(mac), lingerMs);
      // Node must be able to exit even with a linger timer pending, otherwise Homey
      // does not kill the app cleanly on upgrade.
      if (typeof live.lingerTimer.unref === 'function') live.lingerTimer.unref();
    } else {
      this._release(mac);
    }
  }

  _release(mac) {
    if (!this._live.has(mac)) return;
    this._dropLive(mac);
    try {
      if (this._client && this._client.isConnected) {
        // BLE down FIRST, then the subscription: the opposite order tears the link (the
        // TCP stream is serial, so the ESP handles them in order).
        this._client.bleDisconnect(mac);
        this._client._releaseAdvertisements();
      }
    } catch (error) {
      this._log('disconnect failed', error.message);
    }
  }

  // Scans for beds. Used by the pairing flow. The collection itself (and the
  // subscription handling) lives in the client; this layer only translates to the
  // driver's format.
  async discover({ durationMs = 12000 } = {}) {
    return this._serialize('__scan__', async () => {
      const client = await this._ensureClient();
      const entries = await client.scan({ durationMs });

      return entries.map((entry) => ({
        mac: addressToMac(entry.address),
        localName: entry.localName || '',
        rssi: entry.rssi,
        addressType: entry.addressType ?? null,
        serviceUuids: entry.serviceUuids || [],
      })).sort((a, b) => b.rssi - a.rssi);
    });
  }

  // The WiFi signal of the ESP32 running the proxy. No BLE involved, so this does
  // not lock out the bed's remote.
  async wifiSignal() {
    return this._serialize('__scan__', async () => {
      const client = await this._ensureClient();
      return client.wifiSignal();
    });
  }

  // Opens (or reuses) the BLE session to the bed and returns the handles.
  //
  //  - If the linger session is still open it is reused as it is: no waiting for
  //    advertisements, no connecting, no bonding. That is the whole point of
  //    lingering.
  //  - `advertisedType` is stored on the device from pairing. With it known we
  //    skip waiting for an advertisement and ask the ESP to connect directly; it
  //    waits for the next advertisement itself.
  //  - `storedHandles` are GATT handles stored on the device after the first
  //    service discovery. With them we skip getServices (~1 s).
  // Asks the proxy to forget the bond with one bed.
  //
  // The bed normally accepts one bonded controller. If a bond that no longer
  // matches is left over, either here or in the bed, the connection is rejected in
  // exactly the same way as when the pairing window is closed. The alternative on
  // the board is the factory_reset button, but it wipes everything, and on the
  // browser build the WiFi setup goes with it.
  async forgetBond(mac) {
    return this._serialize(mac, async () => {
      const client = await this._ensureClient();
      // An open session must come down first: the bond cannot be removed while it is
      // in use.
      this._release(mac);
      await client.bleUnpair(mac);
      this._handles.delete(mac);
      this._log('bond removed', { mac });
      return true;
    });
  }

  // Opens a BLE session, bonds, and hangs up again at once. No writing, so the bed
  // does not move.
  //
  // Pairing uses this to answer the question it otherwise did not ask: does the bed
  // accept a connection at all? The advertisement alone only says that the bed
  // exists. A user could therefore add the bed without trouble and still be unable
  // to control anything, because the pairing window had closed before the first
  // press.
  async probe(mac, { addressType = null, storedHandles = null, lingerMs = 0 } = {}) {
    return this._serialize(mac, async () => {
      const client = await this._ensureClient();
      const opened = await this._openBed(client, mac, addressType, storedHandles);
      // Pairing releases at once (lingerMs = 0, as before). The measurement tool asks
      // for a linger, so that the read right after lands in the SAME session: without
      // it, it collides with the disconnect still in progress.
      this._scheduleRelease(mac, lingerMs);
      return {
        rssi: opened.rssi,
        addressType: opened.addressType,
        // The whole set of handles goes out with it. Pairing does not use it, but the
        // measurement tool must be able to print the GATT tree without reading the log.
        handles: {
          commandHandle: opened.commandHandle,
          statusHandle: opened.statusHandle,
          statusCccdHandle: opened.statusCccdHandle,
          dpgHandle: opened.dpgHandle,
          dpgCccdHandle: opened.dpgCccdHandle,
        },
      };
    });
  }

  // The whole GATT tree, unprocessed.
  //
  // resolveHandles picks out the four characteristics WE know, which is right in
  // normal use. But for a user with a different control box to show what theirs
  // has, the whole tree is needed: TD5 Advanced is said to have its own position
  // characteristics (99fa0025 to 99fa0028) that do not exist here.
  async listServices(mac, { addressType = null, lingerMs = 0 } = {}) {
    return this._serialize(mac, async () => {
      const client = await this._ensureClient();
      // Release the session and forget the handles, so _openBed does a REAL discovery.
      // If we reuse an open session it skips that, and a separate getServices on the
      // same session is never answered.
      this._release(mac);
      this._handles.delete(mac);
      this._services.delete(mac);
      try {
        await this._openBed(client, mac, addressType, null);
        return this._services.get(mac) || [];
      } finally {
        this._scheduleRelease(mac, lingerMs);
      }
    });
  }

  // Reads the status channel (99fa0003) once.
  //
  // The handles for that channel have always been looked up and stored, but nothing
  // has used them: the app only knows what it has sent itself, never what the bed
  // says. What the channel actually contains on TD5 is not known, so this is first
  // of all a measurement tool.
  async readStatus(mac, { addressType = null, storedHandles = null, lingerMs = 0 } = {}) {
    return this._serialize(mac, async () => {
      const client = await this._ensureClient();
      const opened = await this._openBed(client, mac, addressType, storedHandles);
      try {
        if (!opened.statusHandle) {
          throw problem('notLinak', 'This bed does not offer the status characteristic 99fa0003.');
        }
        return await client.gattRead(mac, opened.statusHandle);
      } finally {
        this._scheduleRelease(mac, lingerMs);
      }
    });
  }

  // Subscribes to notifications from the bed. `onData` is called with
  // (Buffer, handle).
  //
  // `channels` are pairs of { handle, cccd }. The default is the status channel
  // alone. `wakeup` sends 0xFE once the subscription is in place: LINAK's desks
  // need a wake command before they start streaming status, and that had to be
  // ruled out here too.
  //
  // The CCCD write is not optional. ESPHome's notify request only registers a
  // callback locally on the ESP, and unless 0x0100 is written to the descriptor the
  // device never sends anything at all. See gattWriteDescriptor.
  //
  // Returns a stop function. The session is kept OPEN as long as the subscription
  // stands, because notifications die with the BLE link, and the stop function is
  // the only thing that releases it. The remote is locked out the whole time the
  // session lives.
  async watchStatus(mac, onData, {
    addressType = null, storedHandles = null, lingerMs = 0, channels = null, wakeup = false,
    onSubscribed = null,
  } = {}) {
    return this._serialize(mac, async () => {
      const client = await this._ensureClient();
      const opened = await this._openBed(client, mac, addressType, storedHandles);

      const wanted = (channels && channels.length
        ? channels
        : [{ handle: opened.statusHandle, cccd: opened.statusCccdHandle }])
        .map(({ handle, cccd }) => ({ handle: Number(handle), cccd: Number(cccd) || null }))
        .filter(({ handle }) => handle);

      if (!wanted.length) {
        this._scheduleRelease(mac, lingerMs);
        throw problem('notLinak', 'This bed does not offer the status characteristic 99fa0003.');
      }

      // The listener is set up BEFORE the subscription is enabled: the bed can send its
      // first notification the moment the CCCD is written.
      const listening = wanted.map(({ handle }) => handle);
      const off = client.onNotify((frame) => {
        if (!listening.includes(frame.handle)) return;
        if (String(frame.mac).toUpperCase() !== String(mac).toUpperCase()) return;
        onData(frame.data, frame.handle);
      });

      const subscribed = [];
      try {
        for (const { handle, cccd } of wanted) {
          // The order is deliberate: the callback first, then the CCCD. The other way round
          // the device could send before the ESP knows where the notifications go.
          await client.gattNotify(mac, handle, { enable: true });
          if (cccd) {
            await client.gattWriteDescriptor(mac, cccd, Buffer.from([0x01, 0x00]));
            // Read it back. An acknowledged write is not proof that the device holds 0x0100,
            // and without that verification a dead subscription looks exactly like a live
            // one.
            try {
              const seen = await client.gattReadDescriptor(mac, cccd);
              const value = seen.toString('hex') || '(empty)';
              this._log('CCCD after writing', { cccd, value });
              if (onSubscribed) onSubscribed({ handle, cccd, cccdValue: value });
            } catch (error) {
              this._log('could not read the CCCD back', { cccd, error: error.message });
              if (onSubscribed) onSubscribed({ handle, cccd, cccdValue: null });
            }
          }
          subscribed.push({ handle, cccd });
        }
        if (wakeup) await client.gattWrite(mac, opened.commandHandle, encodeCommand('wakeup'));
      } catch (error) {
        off();
        this._scheduleRelease(mac, lingerMs);
        throw error;
      }

      this._log('listening for notifications', { mac, subscribed, wakeup });

      return async () => {
        off();
        // The bed may have dropped the link in the meantime; unsubscribing is then
        // pointless, not an error.
        for (const { handle, cccd } of subscribed) {
          try {
            if (cccd) await client.gattWriteDescriptor(mac, cccd, Buffer.from([0x00, 0x00]));
            await client.gattNotify(mac, handle, { enable: false });
          } catch (error) {
            this._log('unsubscribe failed', { handle, error: error.message });
          }
        }
        this._scheduleRelease(mac, lingerMs);
      };
    });
  }

  async _openBed(client, mac, advertisedType = null, storedHandles = null) {
    const live = this._live.get(mac);
    if (live && live.client === client) {
      if (live.lingerTimer) { clearTimeout(live.lingerTimer); live.lingerTimer = null; }
      const handles = this._handles.get(mac) || storedHandles;
      if (handles) return { ...handles, rssi: null, reused: true };
      // No handles to reuse: fall through to a full open.
      this._release(mac);
    }

    let addressType;
    let rssi = null;
    if (advertisedType === null || advertisedType === undefined) {
      const seen = await client.waitForDevice(mac, { timeoutMs: 15000 });
      addressType = resolveAddressType(mac, seen.addressType);
      rssi = seen.rssi;
    } else {
      addressType = resolveAddressType(mac, advertisedType);
    }

    // CRITICAL, proven with probes against real hardware 2026-08-14: without an
    // active advertisement subscription on the API connection, ESPHome (2026.7.4)
    // tears down the connection attempt immediately ("Disconnect before
    // connected"). That is what broke v0.10.0, not the cache flag. The subscription
    // is therefore held as long as the BLE session lives, and released AFTER the
    // disconnect (the opposite order tears the link, documented back in the Geberit
    // days). The refcount in the client copes with two beds plus scanning.
    client._acquireAdvertisements();
    let handles = this._handles.get(mac) || storedHandles || null;
    try {
      // Always without cache: CONNECT_V3_WITH_CACHE also fails in other ways against
      // this ESPHome version (tried and reverted in v0.10.1).
      await client.bleConnect(mac, { addressType });
    } catch (error) {
      // The address type is an educated guess when the advertisement does not state it:
      // 0xC0 in the MSB means random, otherwise public. If the guess is wrong, the ESP
      // answers exactly as when the bed is outside its pairing window, and then the
      // user hunts a fault that does not exist. One more attempt with the opposite type
      // costs a few seconds and rules out that confusion.
      if (![133, 256, 62].includes(error.bleError)) {
        client._releaseAdvertisements();
        throw error;
      }

      const otherType = addressType === ADDRESS_TYPE.RANDOM
        ? ADDRESS_TYPE.PUBLIC
        : ADDRESS_TYPE.RANDOM;
      this._log('connection rejected, trying the opposite address type', { mac, addressType, otherType });

      try {
        await client.bleConnect(mac, { addressType: otherType });
        addressType = otherType;
      } catch {
        client._releaseAdvertisements();
        // The first error describes the situation best: the type was not the problem.
        throw error;
      }
    }

    try {
      if (!handles) {
        const services = await client.getServices(mac);
        this._services.set(mac, services);
        handles = resolveHandles(services);
        this._log('handles discovered', { mac, ...handles });
      }
      this._handles.set(mac, handles);

      // Bonding unlocks the command channel. Without it handle 16 answers everything
      // with ATT error 5. The bond follows the BLE session, not the device, so it has
      // to be redone every time we connect.
      //
      // The DPG sequence (7f 86 00 + handshake) was first assumed to be the key. It is
      // not: the writes are acknowledged, but the command channel stays locked.
      // Confirmed in operation 2026-08-10.
      await client.blePair(mac);
    } catch (error) {
      // If discovery or bonding fails, both the BLE link and the subscription must be
      // cleaned up, in the right order (BLE first).
      try { client.bleDisconnect(mac); } catch { /* ignored */ }
      client._releaseAdvertisements();
      throw error;
    }

    this._live.set(mac, { client, lingerTimer: null });
    // addressType is returned too: if the guess turned out wrong, the device should
    // store the one that worked, so the next connection hits at once.
    return { ...handles, rssi, addressType };
  }

  // Safety net around writing:
  //  - ATT 5: the bond slipped, so bond again and retry (once).
  //  - ATT 1: Invalid Handle, the stored handles no longer match (e.g. after a
  //    firmware update on the bed). Drop the cache so the next command runs a full
  //    service discovery instead of failing forever.
  async _write(client, mac, handles, payload) {
    try {
      await client.gattWrite(mac, handles.commandHandle, payload);
    } catch (error) {
      if (error.attError === 1) {
        // The device notices this itself through error.attError and discards its stored
        // handles; the next command does a full discovery.
        this._handles.delete(mac);
        throw error;
      }
      if (error.attError !== 5 || handles._repaired) throw error;
      this._log('the command channel was locked, bonding again');
      handles._repaired = true;
      await client.blePair(mac);
      await client.gattWrite(mac, handles.commandHandle, payload);
    }
  }

  // Opens the session and does the FIRST write, reopening if a reused linger
  // session turns out to be dead.
  //
  // The bed can drop the BLE link before the linger window is over, and a button
  // press can arrive before the bleDisconnected event has been handled. The first
  // write then fails with ESP error -1 against a link we believed was open. The fix
  // is to throw the session away and connect fresh once, not to show the error to
  // the user.
  //
  // The first write is always WITH response: it also reveals that the channel is
  // locked (ATT 5), which would otherwise vanish silently, since response=false is
  // acknowledged locally by ESPHome whatever the bed thinks.
  async _openAndWrite(client, mac, addressType, storedHandles, payload) {
    let handles = await this._openBed(client, mac, addressType, storedHandles);
    try {
      await this._write(client, mac, handles, payload);
    } catch (error) {
      if (!handles.reused) throw error;
      this._log('the linger session was dead, reconnecting', error.message);
      this._release(mac);
      handles = await this._openBed(client, mac, addressType, storedHandles);
      await this._write(client, mac, handles, payload);
    }
    return handles;
  }

  // Runs a command. `durationSeconds` only applies to motor commands; light and
  // stop are sent once. `lingerMs` controls how long the BLE session is kept open
  // afterwards.
  async sendCommand(mac, command, {
    durationSeconds = 4,
    addressType = null,
    storedHandles = null,
    lingerMs = 0,
    onStarted = null,
  } = {}) {
    const motor = isMotorCommand(command);

    // A new movement press REPLACES the one running, as on the remote. Without this
    // the press queues behind a movement that can last 45 seconds, and several
    // presses are played out one after another, which feels like the app hanging. The
    // ticket also cancels presses waiting in the queue: only the NEWEST press should
    // actually run.
    let ticket = null;
    if (motor) {
      ticket = (this._latest.get(mac) || 0) + 1;
      this._latest.set(mac, ticket);
      const running = this._running.get(mac);
      if (running) running.cancelled = 'replaced';
    } else {
      // A light command during a movement must not queue behind it (up to 45 s and the
      // button times out). The movement loop drains the side channel between repeats,
      // which is safe since the loop owns the socket and controls the timing. Writing
      // outside the loop collides in the ESP's BLE queue (documented -1).
      const running = this._running.get(mac);
      if (running && !running.cancelled) {
        return new Promise((resolve, reject) => {
          running.pending.push({ payload: encodeCommand(command), command, resolve, reject });
        });
      }
    }

    return this._serialize(mac, async () => {
      if (motor && this._latest.get(mac) !== ticket) {
        this._log('press superseded by a newer press', { mac, command });
        return { command, repeats: 0, stoppedBy: 'replaced' };
      }

      const client = await this._ensureClient();
      let handles = null;

      // The token is set BEFORE connecting: a stop press arriving while we are still
      // connecting must cancel the movement, not be overridden by it. `cancelled`
      // carries the reason ('stopped'/'replaced'): the device needs the distinction so
      // it does not set the wrong state. `pending` is the side channel for light
      // during movement.
      const token = { cancelled: null, pending: [] };

      try {
        const payload = encodeCommand(command);
        if (motor) this._running.set(mac, token);

        handles = await this._openAndWrite(client, mac, addressType, storedHandles, payload);

        // The movement is under way: acknowledge to whoever is waiting for the start.
        // Used by the buttons, which must not hang until the movement is DONE.
        if (onStarted) {
          try { onStarted(); } catch { /* a listener error must not break the command */ }
        }

        if (!motor) {
          // Light commands must NOT be followed by stop: 0xFF is a motor command and turns
          // the light off again immediately.
          return {
            command,
            repeats: 1,
            rssi: handles.rssi,
            handles: this._plainHandles(handles),
            addressType: handles.addressType,
          };
        }

        // durationSeconds is an upper limit, not a fixed run time. The buttons run until
        // the user presses stop; the limit is the safety net that keeps the bed from
        // running on if something hangs.
        const deadline = Date.now() + Math.max(0, durationSeconds) * 1000;
        let repeats = 1;   // the first write went in _openAndWrite

        // An identical frame every 100 ms for up to several minutes: build it once
        // instead of 4x Buffer.concat + a BigInt varint per write.
        const frame = client.buildGattWriteFrame(mac, handles.commandHandle, payload);

        // The rest without response. With response we only managed ~3 writes a second on
        // a weak link, and the motor stops if it does not hear the command again within
        // ~200 ms. Access is already confirmed above.
        while (Date.now() < deadline && !token.cancelled) {
          client.writeRaw(frame);
          repeats++;
          await this._drainPending(client, mac, handles, token);
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          await sleep(Math.min(REPEAT_INTERVAL_MS, remaining));
        }

        // If the stop came from the user, stop() has already written 0xFF straight into
        // the session. Sending another stop on top of it collides in the ESP's BLE queue
        // and is rejected with ESP_FAIL (-1), which was the error banner that showed up
        // in the app. The motor is safe either way: without repeats it stops by itself
        // within ~200 ms.
        if (!token.cancelled) {
          try {
            await client.gattWrite(mac, handles.commandHandle, encodeCommand('stop'));
          } catch (error) {
            this._log('the final stop did not get through', error.message);
            this._release(mac);
          }
        }

        // Light that came in just as the movement ended: the session is still open.
        await this._drainPending(client, mac, handles, token);

        return {
          command,
          repeats,
          rssi: handles.rssi,
          handles: this._plainHandles(handles),
          addressType: handles.addressType,
          stoppedBy: token.cancelled || 'timeout',
        };
      } finally {
        this._running.delete(mac);
        // If the movement died with light jobs in the side channel, they must be
        // rejected: a promise that never settles gives a button that spins forever.
        for (const job of token.pending.splice(0)) {
          job.reject(problem('bedRejected', 'The movement was interrupted before the light command was sent'));
        }
        this._scheduleRelease(mac, lingerMs);
      }
    });
  }

  // Drains the side channel: light commands that arrived while the movement is
  // running. Written WITH response between repeats, at the loop's own pace, which
  // is the only collision-free way to share the socket.
  async _drainPending(client, mac, handles, token) {
    while (token.pending.length) {
      const job = token.pending.shift();
      try {
        await client.gattWrite(mac, handles.commandHandle, job.payload);
        job.resolve({ command: job.command, repeats: 1, rssi: null });
      } catch (error) {
        job.reject(error);
      }
    }
  }

  // Without the _repaired flag and other internal fields: this is what gets stored
  // on the device.
  _plainHandles(handles) {
    return {
      commandHandle: handles.commandHandle,
      statusHandle: handles.statusHandle,
      statusCccdHandle: handles.statusCccdHandle,
      dpgHandle: handles.dpgHandle,
    };
  }

  // Stops immediately. Does NOT queue: a stop that has to wait for the movement it
  // should abort to finish is useless.
  async stop(mac, { lingerMs = 0 } = {}) {
    const token = this._running.get(mac);
    if (token) token.cancelled = 'stopped';

    // Stop also discards presses waiting in the queue. Without this a queued press
    // would start the movement again AFTER the user pressed stop.
    this._latest.set(mac, (this._latest.get(mac) || 0) + 1);

    // Nothing is running and no session is open: there is nothing to stop. Connecting
    // (~1.5 s) and then lingering (which locks out the remote for 20 s) to write 0xFF
    // to a bed standing still is pure cost.
    if (!token && !this._live.has(mac)) {
      return { command: 'stop', repeats: 0, noop: true };
    }

    const client = await this._ensureClient();
    const handles = this._handles.get(mac);

    // With an open session (movement in progress, or lingering) stop is written
    // straight in. Otherwise we have to connect the normal way.
    if (!handles || !this._live.has(mac)) return this.sendCommand(mac, 'stop', { lingerMs });

    await client.gattWrite(mac, handles.commandHandle, encodeCommand('stop'), { withResponse: false });
    this._scheduleRelease(mac, lingerMs);
    return { command: 'stop', repeats: 1, interrupted: Boolean(token) };
  }

  // The bed has been deleted from Homey. Without this the movement lives on in this
  // class: the device that started it is gone, but the loop here knows nothing of
  // Homey devices, so it would drive the motor to the safety limit (up to 45 s)
  // after the user deleted the bed.
  //
  // No NEW connection to send stop: without repeats the motor stops by itself
  // within ~200 ms, and connecting to a bed the user has just removed would lock
  // out the remote for no reason.
  //
  // Everything here is per MAC, so another bed is not touched. The call is
  // idempotent.
  forget(mac) {
    const token = this._running.get(mac);
    if (token) token.cancelled = 'removed';

    // Presses waiting in the queue must not start the movement again afterwards.
    this._latest.set(mac, (this._latest.get(mac) || 0) + 1);

    // Releases the BLE link if one is open. _release is a no-op without a session,
    // and _scheduleRelease in the finally block then finds nothing to do.
    this._release(mac);
    this._handles.delete(mac);
    // _queues is deliberately kept: the chain may have a command in flight, and
    // replacing it would let a new command past the serialisation.
  }

  async destroy() {
    const client = this._client;
    this._client = null;
    for (const mac of [...this._live.keys()]) this._dropLive(mac);
    this._handles.clear();
    if (client) await client.close().catch(() => {});
  }
}

module.exports = { BedProxy };
