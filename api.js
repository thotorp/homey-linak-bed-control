'use strict';

// Kodene herfra oversettes av innstillingssiden, som har sine egne
// språktabeller. Derfor returneres `code` og ikke en ferdig setning: en
// feilmelding på engelsk inne i en norsk side er verre enn ingen.
const failed = (error) => ({
  ok: false,
  code: (error && error.code) || 'OTHER',
  message: String((error && error.message) || error || ''),
});

module.exports = {
  // Innstillingssiden bærer sine egne språktabeller, siden appen ikke har en
  // locales/-mappe. Den kan ikke lese språket selv: Homey.getLanguage er ikke
  // en del av API-et for en innstillingsvisning, og falt stille gjennom til
  // nettleserspråket, så en norsk Homey viste engelsk side.
  async language({ homey }) {
    return { ok: true, language: homey.i18n.getLanguage() };
  },

  // Sengenes Bluetooth-signal slik appen sist så det. Rene lagrede verdier,
  // så siden kan hente dette når den åpnes uten å røre radioen.
  async bedSignals({ homey }) {
    return { ok: true, beds: homey.app.bedSignals() };
  },

  // Brukes av innstillingssiden for å bekrefte adressen før den lagres.
  // Selve testen ligger i app.js, siden paringen bruker den samme.
  async testProxy({ homey, query }) {
    return homey.app.testProxyConnection(
      String(query.host || '').trim(),
      Number(query.port || 6053),
      String(query.key || ''),
    );
  },

  // Tilstanden til kortet: firmwareversjon, WiFi-signal og chiptemperatur.
  async proxyDiagnostics({ homey }) {
    try {
      return { ok: true, ...await homey.app.proxyDiagnostics() };
    } catch (error) {
      return failed(error);
    }
  },

  // Spør kortet og nettsiden. Tar noen sekunder; siden viser «ser etter».
  async firmwareLook({ homey }) {
    try {
      return { ok: true, ...await homey.app.firmware().look() };
    } catch (error) {
      return failed(error);
    }
  },

  // Billig: svarer på det forrige søk og pågående jobb vet, uten nettverk.
  async firmwareStatus({ homey }) {
    try {
      return { ok: true, ...homey.app.firmware().status() };
    } catch (error) {
      return failed(error);
    }
  },

  // Starter installasjonen og svarer med én gang. Framdriften hentes med
  // firmwareStatus: en POST som står åpen i et halvt minutt ville uansett
  // blitt brutt av Homeys egen tidsgrense.
  //
  // Med `version` settes kortet på nettopp den versjonen, også en eldre. Uten
  // installeres det søket fant, og bare hvis det er nyere.
  async firmwareInstall({ homey, body }) {
    try {
      const version = body && body.version ? String(body.version) : null;
      return { ok: true, ...await homey.app.firmware().install(version) };
    } catch (error) {
      return failed(error);
    }
  },

  // Slår automatisk oppdatering av eller på. `hour` null betyr når som helst.
  async firmwareAuto({ homey, body }) {
    try {
      const hour = body && Number.isInteger(body.hour) ? body.hour : null;
      return { ok: true, ...homey.app.firmware().setAuto({ on: Boolean(body && body.on), hour }) };
    } catch (error) {
      return failed(error);
    }
  },
};
