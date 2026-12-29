'use strict';

const Homey = require('homey');
const { problem } = require('../../lib/messages');

// The under-bed light as a SEPARATE device, with Homey's standard onoff.
//
// The reason is voice control. The bed's own capabilities (linak_bed_*) are
// invisible to Google Home and Alexa: only Homey's standard capabilities are
// mapped to their traits, and a custom button has no trait to be. The light is
// the only function on the bed with clean on/off semantics, and therefore the
// only one that can be mapped honestly. The motors need repeated pulses and
// have no readable position at all (measured, see tools/read-status.js), so
// they cannot be expressed as a dimmer or a blind without lying.
//
// The device has no radio of its own. It controls the bed that is already
// paired, just like "Both beds", so pairing here only creates the device.
// The names are here and not in locales/, for the same reason as everything
// else in this app: the folder does not exist, and homey.__ would return the
// key itself.
const LIGHT_WORD = Object.freeze({
  en: 'light', no: 'lys', ar: 'إضاءة', da: 'lys', de: 'Licht', es: 'luz',
  fr: 'lumière', it: 'luce', ko: '조명', nl: 'licht', pl: 'światło',
  ru: 'подсветка', sv: 'belysning',
});

// The group light gets its own name instead of "<group name> light": a compound
// like that becomes unreadable in several of the languages.
const GROUP_NAME = Object.freeze({
  en: 'Both beds light',
  no: 'Lys begge senger',
  ar: 'إضاءة كلا السريرين',
  da: 'Lys begge senge',
  de: 'Licht beide Betten',
  es: 'Luz de ambas camas',
  fr: 'Lumière des deux lits',
  it: 'Luce di entrambi i letti',
  ko: '두 침대 조명',
  nl: 'Licht beide bedden',
  pl: 'Światło obu łóżek',
  ru: 'Подсветка обеих кроватей',
  sv: 'Belysning båda sängarna',
});

const GROUP_ID = 'all-beds-light';

class BedLightDriver extends Homey.Driver {
  async onPair(session) {
    // See the comment in bed/driver.js: the template does not call
    // onPairListDevices itself in all cases, and an explicit listener costs
    // nothing.
    session.setHandler('list_devices', () => this.onPairListDevices());
  }

  _language() {
    const tag = String(this.homey.i18n.getLanguage() || 'en').toLowerCase().slice(0, 2);
    return (tag === 'nb' || tag === 'nn') ? 'no' : tag;
  }

  async onPairListDevices() {
    const language = this._language();
    const lightWord = LIGHT_WORD[language] || LIGHT_WORD.en;

    let beds = [];
    try {
      beds = this.homey.drivers.getDriver('bed').getDevices();
    } catch (error) {
      this.error('Could not find the bed driver', error.message);
    }

    // An empty list would not say that the bed has to come first.
    if (!beds.length) throw this.homey.app.userError(problem('noBeds'));

    // One light device per bed. Without this filtering the beds would show up
    // again every time, and a duplicate would control the same light as the
    // first one.
    const taken = new Set(this.getDevices().map((device) => String(device.getData().id)));

    const candidates = beds.map((bed) => {
      const mac = String(bed.getStoreValue('mac') || bed.getData().id).toUpperCase();
      return { bed, mac, id: `${mac}-light` };
    }).filter(({ id }) => !taken.has(id));

    const offered = candidates.map(({ bed, mac, id }) => ({
      name: `${bed.getName()} ${lightWord}`,
      data: { id },
      store: { mac },
    }));

    // The group light first in the list: it is what most people are after when
    // they have two beds. With fewer than two beds there is no group to make.
    if (beds.length > 1 && !taken.has(GROUP_ID)) {
      offered.unshift({
        name: GROUP_NAME[language] || GROUP_NAME.en,
        data: { id: GROUP_ID },
        store: { group: true },
      });
    }

    this.log(`${beds.length} bed(s) paired, ${offered.length} light device(s) to offer`);
    return offered;
  }
}

module.exports = BedLightDriver;
