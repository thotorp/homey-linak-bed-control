'use strict';

const Homey = require('homey');

// Undersengslyset som EGEN enhet, med Homeys standard onoff.
//
// Grunnen er stemmestyring. Sengens egne kapabiliteter (linak_bed_*) er
// usynlige for Google Home og Alexa: bare Homeys standardkapabiliteter er
// koblet til deres traits, og en egendefinert knapp har ingen trait å være.
// Lyset er den eneste funksjonen på sengen med ren av/på-semantikk, og dermed
// den eneste som kan mappes ærlig. Motorene krever gjentatte pulser og har
// ingen lesbar posisjon i det hele tatt (målt, se tools/read-status.js), så de
// kan ikke uttrykkes som en dimmer eller en rullegardin uten å lyve.
//
// Enheten har ingen egen radio. Den styrer sengen som alt er paret, akkurat
// som «Begge senger», så paringen her oppretter bare enheten.
// Navnene står her og ikke i locales/, av samme grunn som alt annet i denne
// appen: mappa finnes ikke, og homey.__ ville returnert selve nøkkelen.
const LIGHT_WORD = Object.freeze({
  en: 'light', no: 'lys', ar: 'إضاءة', da: 'lys', de: 'Licht', es: 'luz',
  fr: 'lumière', it: 'luce', ko: '조명', nl: 'licht', pl: 'światło',
  ru: 'подсветка', sv: 'belysning',
});

// Gruppelyset får et eget navn i stedet for «<gruppenavn> lys»: en sammensetning
// blir uleselig på flere av språkene.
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
    // Se kommentaren i bed/driver.js: malen kaller ikke onPairListDevices selv
    // i alle tilfeller, og en eksplisitt lytter koster ingenting.
    session.setHandler('list_devices', () => this.onPairListDevices());
  }

  _language() {
    const tag = String(this.homey.i18n.getLanguage() || 'en').toLowerCase().slice(0, 2);
    return (tag === 'nb' || tag === 'nn') ? 'no' : tag;
  }

  async onPairListDevices() {
    const sprak = this._language();
    const lightWord = LIGHT_WORD[sprak] || LIGHT_WORD.en;

    let beds = [];
    try {
      beds = this.homey.drivers.getDriver('bed').getDevices();
    } catch (error) {
      this.error('Fant ikke sengedriveren', error.message);
    }

    // Én lysenhet per seng. Uten denne lukingen ville sengene dukket opp på
    // nytt hver gang, og en duplikat ville styrt samme lys som den første.
    const taken = new Set(this.getDevices().map((device) => String(device.getData().id)));

    const candidates = beds.map((bed) => {
      const mac = String(bed.getStoreValue('mac') || bed.getData().id).toUpperCase();
      return { bed, mac, id: `${mac}-light` };
    }).filter(({ id }) => !taken.has(id));

    const liste = candidates.map(({ bed, mac, id }) => ({
      name: `${bed.getName()} ${lightWord}`,
      data: { id },
      store: { mac },
    }));

    // Gruppelyset først i lista: det er det de fleste er ute etter når de har
    // to senger. Under to senger er det ingen gruppe å lage.
    if (beds.length > 1 && !taken.has(GROUP_ID)) {
      liste.unshift({
        name: GROUP_NAME[sprak] || GROUP_NAME.en,
        data: { id: GROUP_ID },
        store: { group: true },
      });
    }

    this.log(`${beds.length} seng(er) paret, ${liste.length} lysenhet(er) å tilby`);
    return liste;
  }
}

module.exports = BedLightDriver;
