'use strict';

const Homey = require('homey');
const { BedProxy } = require('./lib/bed-proxy');
const { crossedBelow } = require('./lib/signal-threshold');
const { FirmwareUpdater } = require('./lib/firmware-update');
const { noticeFor } = require('./lib/firmware-notices');
const { EsphomeApiClient } = require('./lib/esphome-api');
const {
  resolveProxyConfig, isValidHost, isValidKey, isValidPort, cleanKey,
  SETTING_HOST, SETTING_PORT, SETTING_KEY, DEFAULT_PORT,
} = require('./lib/proxy-config');

// Automatisk firmware-oppdatering: { on, hour, failed }. Egen nøkkel, ikke en del
// av proxy-oppsettet, så en adresseendring ikke rører brukerens valg.
const SETTING_AUTO = 'firmwareAuto';

class LinakBedApp extends Homey.App {
  async onInit() {
    this._proxy = null;
    this._firmware = null;
    this.registerFlowCards();
    this._startFirmwareClock();

    // Endrer brukeren proxy-adressen, rives den gamle klienten ned slik at
    // neste kall bygger en ny mot riktig vert.
    this.homey.settings.on('set', (key) => {
      if ([SETTING_HOST, SETTING_PORT, SETTING_KEY].includes(key)) this.resetProxy();
    });

    const { host, port, source } = resolveProxyConfig(this.homey.settings);
    this.log(`LINAK Bed v${this.manifest.version} initialized — proxy ${host || '(not set)'}:${port} (${source})`);
  }

  // All BLE går gjennom ESPHome-proxyen, ikke Homeys egen radio. Homey Pro står
  // for langt unna soverommet til at dens egen BLE er brukbar mot sengene.
  getProxy() {
    if (!this._proxy) {
      const { host, port, key } = resolveProxyConfig(this.homey.settings);
      // Fersk installasjon uten lagret adresse. Uten denne beskjeden ville
      // brukeren fått «EsphomeApiClient krever host» ut av et Flow-kort.
      if (!host) {
        throw new Error('No Bluetooth proxy address is set. Open the app settings and enter the address of the ESP32 running ESPHome.');
      }
      this._proxy = new BedProxy({
        host,
        port,
        encryptionKey: key,
        log: (...args) => this.log('[proxy]', ...args),
      });
      this._proxy.on('error', (error) => this.error('Proxy-feil', error));
      this.log(`ESPHome BLE-proxy klient opprettet mot ${host}:${port}`
        + `${key ? ' (kryptert)' : ''}`);
    }
    return this._proxy;
  }

  // Kobler til, henter enhetsinfo og kobler ned igjen — ingen BLE involvert.
  // Ligger her og ikke i api.js fordi både innstillingssiden og paringen bruker
  // den; en seng som pares skal ikke kunne godta en proxy innstillingene avviser.
  async testProxyConnection(host, port = DEFAULT_PORT, encryptionKey = '') {
    if (!isValidHost(host)) throw new Error('Invalid address');
    if (!isValidPort(port)) throw new Error('Invalid port');
    if (!isValidKey(encryptionKey)) {
      throw new Error('That does not look like an ESPHome encryption key. It is 32 bytes of base64, as in the api: encryption: key: line.');
    }

    const client = new EsphomeApiClient({
      host: host.trim(),
      port,
      encryptionKey: cleanKey(encryptionKey) || null,
      clientInfo: 'homey-linak-bed-test',
      log: (...args) => this.log('[test]', ...args),
    });

    // En 'error' uten lytter kaster og tar ned hele appen — og en test mot en
    // proxy som er nede er nettopp situasjonen der socketfeil oppstår. Feilen
    // rapporteres uansett via connect()-avvisningen under.
    client.on('error', () => {});

    try {
      await client.connect({ timeoutMs: 8000 });
      const info = await client.deviceInfo();
      return {
        name: info.friendlyName || info.name,
        esphomeVersion: info.esphomeVersion,
        model: info.model,
        macAddress: info.macAddress,
        // Uten bluetooth_proxy i konfigurasjonen er noden ubrukelig for oss,
        // og feilen ville ellers først dukket opp under paring.
        bluetoothProxy: info.bluetoothProxyFeatureFlags > 0,
      };
    } finally {
      await client.close().catch(() => {});
    }
  }

  // Kalles når en seng slettes. Bruker den EKSISTERENDE klienten — finnes det
  // ingen, er det heller ingenting i gang som må stoppes, og å opprette en her
  // ville kastet på en fersk installasjon uten adresse.
  forgetBed(mac) {
    if (this._proxy) this._proxy.forget(mac);
  }

  resetProxy() {
    this._firmware = null;
    const pending = this._destroyProxy('Proxy-innstilling endret — kobler ned eksisterende klient');
    // Fyr-og-glem her er greit: en innstillingsendring haster ikke.
    pending.catch((error) => this.error('Nedkobling av proxy-klient feilet', error));
  }

  async _destroyProxy(reason) {
    if (!this._proxy) return;
    const previous = this._proxy;
    this._proxy = null;
    if (reason) this.log(reason);
    await previous.destroy();
  }

  async onUninit() {
    // MÅ awaites: uten dette dreper Homey prosessen før BLE-nedkoblingen er
    // sendt, og sengen holder linken — fjernkontrollen er da utestengt til
    // ESP-ens egen timeout. Skjer ved hver appoppdatering.
    await this._destroyProxy('Appen stopper — kobler ned proxy-klienten')
      .catch((error) => this.error('Nedkobling ved stopp feilet', error));
  }

  // ---- Firmware og diagnostikk på proxyen -------------------------------

  // Kortvarig ESPHome-økt. Brukes av testen, diagnostikken og firmware-søket:
  // ingen av dem skal arve BLE-økten til sengene, og en økt som står åpen
  // koster minne på en ESP32 som har lite av det.
  async _withClient(fn, { timeoutMs = 8000 } = {}) {
    const { host, port, key } = resolveProxyConfig(this.homey.settings);
    if (!host) throw new Error('No Bluetooth proxy address is set. Open the app settings and enter the address of the ESP32 running ESPHome.');

    const client = new EsphomeApiClient({
      host,
      port,
      encryptionKey: cleanKey(key) || null,
      clientInfo: 'homey-linak-bed-diag',
      log: () => {},
    });
    // En 'error' uten lytter kaster og tar ned hele appen.
    client.on('error', () => {});
    try {
      await client.connect({ timeoutMs });
      return await fn(client);
    } finally {
      await client.close().catch(() => {});
    }
  }

  // Alt innstillingssiden viser om kortet, hentet i én økt. Sensorene er
  // valgfrie: eldre firmware har ingen chiptemperatur, og da er null riktigere
  // enn et oppdiktet tall.
  async proxyDiagnostics() {
    return this._withClient(async (client) => {
      const info = await client.deviceInfo();
      const [signal, temperature] = await Promise.all([
        client.wifiSignal({ timeoutMs: 6000 }).catch(() => null),
        client.chipTemperature({ timeoutMs: 6000 }).catch(() => null),
      ]);
      return {
        name: info.friendlyName || info.name,
        model: info.model,
        esphomeVersion: info.esphomeVersion,
        firmwareVersion: info.projectVersion || null,
        firmwareProject: info.projectName || null,
        macAddress: info.macAddress,
        signal: signal === null ? null : Math.round(signal),
        temperature: temperature === null ? null : Math.round(temperature * 10) / 10,
      };
    });
  }

  // Sengenes Bluetooth-signal, slik appen sist så det. Ingen BLE skjer her:
  // dette er lagrede verdier, så kallet er gratis og låser ikke sengens egen
  // fjernkontroll slik en fersk måling ville gjort.
  //
  // Kortets egen side kan ikke vise dette. Sengene annonserer ingen
  // tjeneste-UUID, bare navnet «Bed 9062» (målt 28.12.2026), og ESPHomes
  // ble_rssi kan ikke slå opp på navn. En publisert firmware kjenner ingen
  // MAC-er, så listen hører hjemme her.
  bedSignals() {
    let beds = [];
    try {
      beds = this.homey.drivers.getDriver('bed').getDevices();
    } catch (error) {
      return [];
    }

    return beds.map((bed) => {
      const at = Number(bed.getStoreValue('signalAt')) || null;
      const rssi = bed.getCapabilityValue('linak_bed_signal');
      return {
        name: bed.getName(),
        mac: String(bed.getStoreValue('mac') || bed.getData().id).toUpperCase(),
        rssi: Number.isFinite(rssi) ? rssi : null,
        at,
        available: bed.getAvailable(),
      };
    }).sort((a, b) => (b.rssi === null ? -Infinity : b.rssi) - (a.rssi === null ? -Infinity : a.rssi));
  }

  // Oppdatereren bor på appen, ikke på enheten: proxyen er felles for begge
  // sengene, og to senger skal ikke kunne sende hvert sitt bilde til samme kort.
  firmware() {
    if (!this._firmware) {
      this._firmware = new FirmwareUpdater({
        board: {
          host: () => resolveProxyConfig(this.homey.settings).host,
          info: () => this._withClient((client) => client.deviceInfo()),
          ready: () => this._refuseWhileMoving(),
          hold: (on) => (on
            ? this._destroyProxy('Firmware: slipper proxyen mens kortet oppdateres')
            : Promise.resolve()),
          back: (ms) => this._waitForProxy(ms),
          language: () => this.homey.i18n.getLanguage(),
          auto: {
            read: () => this.homey.settings.get(SETTING_AUTO) || null,
            write: (verdi) => this.homey.settings.set(SETTING_AUTO, verdi),
            // Homeyens egen tidssone, ikke containerens. En bruker som velger
            // 04 mener klokka fire hjemme hos seg.
            hour: () => this._hourHere(),
          },
          // En oppdatering som skjer om natta skal ikke skje i stillhet: uten
          // denne ville kortet skiftet versjon under brukerens føtter.
          notify: async (slag, version) => {
            const tekst = noticeFor(slag, version, this.homey.i18n.getLanguage());
            if (tekst) await this.homey.notifications.createNotification({ excerpt: tekst });
          },
        },
        log: (...args) => this.log('[firmware]', ...args),
      });
    }
    return this._firmware;
  }

  /** Timen akkurat nå i Homeyens tidssone, 0-23. */
  _hourHere() {
    try {
      const sone = this.homey.clock.getTimezone();
      return Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: sone }).format(new Date()));
    } catch (error) {
      // En ugyldig sone skal ikke stoppe en oppdatering, bare gjøre timen upresis.
      this.error('Klarte ikke lese tidssonen, bruker lokal tid', error);
      return new Date().getHours();
    }
  }

  // Automatikken trenger noen som banker på. Kvarteret er for klokkeslettet:
  // selve oppslaget mot nettet skjer høyst én gang i timen, og bare når
  // brukeren har slått det på. Står det av, koster dette ingenting.
  _startFirmwareClock() {
    this.homey.setInterval(() => {
      this.firmware().tick().catch((error) => this.error('Automatisk firmware-sjekk feilet', error));
    }, 15 * 60 * 1000);
  }

  // Kortet starter på nytt midt i en oppdatering. Gjør det mens en motor går,
  // blir sengen stående i en vilkårlig stilling med linken brutt.
  _refuseWhileMoving() {
    for (const driverId of ['bed', 'all_beds']) {
      let devices = [];
      try {
        devices = this.homey.drivers.getDriver(driverId).getDevices();
      } catch (error) {
        continue;
      }
      for (const device of devices) {
        if (typeof device.isMoving === 'function' && device.isMoving()) {
          throw Object.assign(new Error('a bed is moving'), { code: 'BUSY' });
        }
      }
    }
  }

  // Venter på at kortet svarer igjen etter omstart. Spør sjelden: hvert forsøk
  // er en TCP-tilkobling mot et kort som holder på å starte opp.
  async _waitForProxy(timeoutMs) {
    const frist = Date.now() + timeoutMs;
    let sist = null;
    // Kortet er uansett nede de første sekundene etter at bildet er tatt imot.
    await new Promise((resolve) => this.homey.setTimeout(resolve, 10000));
    while (Date.now() < frist) {
      try {
        return await this._withClient((client) => client.deviceInfo(), { timeoutMs: 6000 });
      } catch (error) {
        sist = error;
        await new Promise((resolve) => this.homey.setTimeout(resolve, 5000));
      }
    }
    throw Object.assign(new Error(`kortet kom ikke tilbake: ${(sist && sist.message) || 'ukjent'}`), { code: 'NOT_BACK' });
  }

  registerFlowCards() {
    this.homey.flow
      .getActionCard('linak_bed_move')
      .registerRunListener(({ device, section, duration }) =>
        device.runMotor(section, Number(duration)));

    this.homey.flow
      .getActionCard('linak_bed_stop_action')
      .registerRunListener(({ device }) => device.stopMovement());

    this.homey.flow
      .getActionCard('linak_bed_light')
      .registerRunListener(({ device, state }) => device.setLight(state === 'on'));

    // Stillinger. Flat er ankeret: begge motorene til endestopp, og derfra
    // er kjente kjøretider repeterbare uten at sengen rapporterer noe.
    this.homey.flow
      .getActionCard('linak_bed_flat')
      .registerRunListener(({ device }) => device.goFlat());

    this.homey.flow
      .getActionCard('linak_bed_preset')
      .registerRunListener(({ device, back, leg }) =>
        device.goToPosition({ back: Number(back), leg: Number(leg) }));

    this.homey.flow
      .getConditionCard('linak_bed_condition_light')
      .registerRunListener(({ device }) => device.lightIsOn());

    // Terskelen bor i flowen, ikke i enheten: to flows kan følge samme seng med
    // hvert sitt nivå. Enheten sender med både ny og forrige verdi, og her
    // avgjøres det om nettopp denne målingen krysset nettopp dette nivået.
    this.homey.flow
      .getDeviceTriggerCard('linak_bed_signal_below')
      .registerRunListener((args, state) => crossedBelow(state, args.level));

    this.homey.flow
      .getConditionCard('linak_bed_condition_signal_below')
      .registerRunListener(({ device, level }) => device.signalBelow(level));

    this.homey.flow
      .getConditionCard('linak_bed_condition_moving')
      .registerRunListener(({ device }) => device.isMoving());

    this.homey.flow
      .getConditionCard('linak_bed_condition_error')
      .registerRunListener(({ device }) => device.isInError());

    // Målingen tar tolv sekunder og svarer derfor med én gang, som knappen.
    this.homey.flow
      .getActionCard('linak_bed_measure')
      .registerRunListener(({ device }) => device.refreshStatus());

    // Samme jobb som Reparer-skjermen, tilgjengelig for en flow.
    this.homey.flow
      .getActionCard('linak_bed_reset_connection')
      .registerRunListener(({ device }) => device.resetConnection());
  }
}

module.exports = LinakBedApp;
