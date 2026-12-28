'use strict';

const Homey = require('homey');

// Virtual device, no BLE scan. It controls the beds that are already paired,
// so all pairing does is create it.
class AllBedsDriver extends Homey.Driver {
  async onPair(session) {
    // The view carries its own texts; see the comment in bed/driver.js.
    session.setHandler('getLanguage', () => this.homey.i18n.getLanguage());

    // See the comment in bed/driver.js: the template does not call
    // onPairListDevices itself when pairing starts in a custom view.
    session.setHandler('list_devices', () => this.onPairListDevices());
  }

  async onPairListDevices() {
    // The name is set directly instead of through homey.__: the app has no
    // locales folder, and the translator would return the key itself. It is
    // read from app.json, where the driver name already exists in every
    // language the app supports, so the two places cannot drift apart.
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
