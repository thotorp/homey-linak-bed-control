'use strict';

const Homey = require('homey');

// Virtuell enhet — ingen BLE-skanning. Den styrer sengene som allerede er
// paret, så det eneste paringen gjør er å opprette den.
class AllBedsDriver extends Homey.Driver {
  async onPair(session) {
    // Visningen bærer sine egne tekster; se kommentaren i bed/driver.js.
    session.setHandler('getLanguage', () => this.homey.i18n.getLanguage());

    // Se kommentaren i bed/driver.js: malen kaller ikke onPairListDevices selv
    // når paringen starter i en egen visning.
    session.setHandler('list_devices', () => this.onPairListDevices());
  }

  async onPairListDevices() {
    // Navnet settes direkte i stedet for via homey.__ — appen har ingen
    // locales-mappe, og oversetteren ville returnert selve nøkkelen. Det hentes
    // fra app.json, der driverens navn allerede står på alle språkene appen
    // støtter, så de to stedene ikke kan komme i utakt.
    return [{
      name: this._driverName(),
      data: { id: 'all-beds' },
    }];
  }

  _driverName() {
    try {
      const mine = this.homey.manifest.drivers.find((driver) => driver.id === 'all_beds');
      return mine.name[this.homey.i18n.getLanguage()] || mine.name.en;
    } catch (error) {
      return 'Both beds';
    }
  }
}

module.exports = AllBedsDriver;
