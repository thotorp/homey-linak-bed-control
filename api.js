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
  async firmwareInstall({ homey }) {
    try {
      return { ok: true, ...homey.app.firmware().install() };
    } catch (error) {
      return failed(error);
    }
  },
};
