'use strict';

const Homey = require('homey');

// Each movement as a SEPARATE device with Homey's standard onoff.
//
// The bed's own capabilities (linak_bed_*) are defined by this app. The Matter
// bridge, Google Home and Alexa only map Homey's standard capabilities, because
// those are the only ones with something to map to, so a custom button is
// invisible outside Homey. On top of that linak_bed_back_up is getable: false,
// and a switch that cannot be read has nothing to report.
//
// A switch works here all the same, and does not lie: it does not claim where
// the bed stands, it says whether the motor is running right now, which the app
// does know. On starts the movement, off stops it, and the app turns the switch
// back off when the movement ends on its own. The maxRunSeconds setting bounds
// every movement anyway, so a switch left on cannot drive a motor forever.
//
// This is a second set, not a replacement. The hold buttons on the bed device
// stay where they are and remain the better control inside Homey.
//
// The device has no radio of its own, like the light and the group: pairing
// here only creates it.

// Only the positions, not the six hold movements the bed also has.
//
// A position has an end: it runs and stops, which is what a switch and a voice
// command can honestly express. Holding "back up" cannot be said out loud, and
// a switch for it would run the motor until maxRunSeconds gave up, with nothing
// to stop at. Offering all eight also meant twenty-four devices for two beds
// and a group, which is not a list anyone wants to read.
//
// The device itself can drive any movement, so adding one back here is a single
// line if a reason ever turns up.
const MOVEMENTS = Object.freeze(['sitUp', 'legRelief', 'flat']);

// The names are here and not in locales/, for the same reason as everywhere
// else in this app: the folder does not exist, and homey.__ would return the
// key itself.
const MOVEMENT_NAMES = Object.freeze({
  backUp: {
    en: 'Back up', no: 'Rygg opp', ar: 'رفع الظهر', da: 'Ryg op', de: 'Rücken hoch',
    es: 'Subir respaldo', fr: 'Dossier en haut', it: 'Schienale su', ko: '등판 올리기',
    nl: 'Rug omhoog', pl: 'Oparcie w górę', ru: 'Спинка вверх', sv: 'Rygg upp',
  },
  backDown: {
    en: 'Back down', no: 'Rygg ned', ar: 'خفض الظهر', da: 'Ryg ned', de: 'Rücken runter',
    es: 'Bajar respaldo', fr: 'Dossier en bas', it: 'Schienale giù', ko: '등판 내리기',
    nl: 'Rug omlaag', pl: 'Oparcie w dół', ru: 'Спинка вниз', sv: 'Rygg ned',
  },
  legUp: {
    en: 'Legs up', no: 'Bein opp', ar: 'رفع الساقين', da: 'Ben op', de: 'Beine hoch',
    es: 'Subir piernas', fr: 'Jambes en haut', it: 'Gambe su', ko: '다리 올리기',
    nl: 'Benen omhoog', pl: 'Nogi w górę', ru: 'Ноги вверх', sv: 'Ben upp',
  },
  legDown: {
    en: 'Legs down', no: 'Bein ned', ar: 'خفض الساقين', da: 'Ben ned', de: 'Beine runter',
    es: 'Bajar piernas', fr: 'Jambes en bas', it: 'Gambe giù', ko: '다리 내리기',
    nl: 'Benen omlaag', pl: 'Nogi w dół', ru: 'Ноги вниз', sv: 'Ben ned',
  },
  bothUp: {
    en: 'Both up', no: 'Begge opp', ar: 'رفع الاثنين', da: 'Begge op', de: 'Beide hoch',
    es: 'Subir ambos', fr: 'Les deux en haut', it: 'Entrambi su', ko: '둘 다 올리기',
    nl: 'Beide omhoog', pl: 'Oba w górę', ru: 'Обе вверх', sv: 'Båda upp',
  },
  bothDown: {
    en: 'Both down', no: 'Begge ned', ar: 'خفض الاثنين', da: 'Begge ned', de: 'Beide runter',
    es: 'Bajar ambos', fr: 'Les deux en bas', it: 'Entrambi giù', ko: '둘 다 내리기',
    nl: 'Beide omlaag', pl: 'Oba w dół', ru: 'Обе вниз', sv: 'Båda ned',
  },
  sitUp: {
    en: 'Sit up', no: 'Sitt opp', ar: 'وضعية الجلوس', da: 'Sid op', de: 'Aufsitzen',
    es: 'Incorporarse', fr: 'Position assise', it: 'Seduto', ko: '앉기',
    nl: 'Rechtop zitten', pl: 'Pozycja siedząca', ru: 'Сесть', sv: 'Sitt upp',
  },
  legRelief: {
    en: 'Leg relief', no: 'Beinavlastning', ar: 'إراحة الساقين', da: 'Benaflastning',
    de: 'Beinentlastung', es: 'Descanso de piernas', fr: 'Soulagement des jambes',
    it: 'Sollievo gambe', ko: '다리 완화', nl: 'Beenontlasting',
    pl: 'Odciążenie nóg', ru: 'Разгрузка ног', sv: 'Benavlastning',
  },
  // Not a motor but a timed run of both sections down, from the bed's own
  // flatSeconds setting; see goFlat() on the bed device.
  flat: {
    en: 'Flat', no: 'Flatt', ar: 'مستوٍ', da: 'Fladt', de: 'Flach',
    es: 'Plana', fr: 'À plat', it: 'Piatto', ko: '평평하게', nl: 'Vlak',
    pl: 'Płasko', ru: 'Ровно', sv: 'Platt',
  },
});

// Prefix for the devices that drive every bed at once, so the name says so.
const GROUP_PREFIX = Object.freeze({
  en: 'Both beds', no: 'Begge senger', ar: 'كلا السريرين', da: 'Begge senge',
  de: 'Beide Betten', es: 'Ambas camas', fr: 'Les deux lits', it: 'Entrambi i letti',
  ko: '두 침대', nl: 'Beide bedden', pl: 'Oba łóżka', ru: 'Обе кровати',
  sv: 'Båda sängarna',
});

class BedMoveDriver extends Homey.Driver {
  async onPair(session) {
    session.setHandler('list_devices', () => this.onPairListDevices());
  }

  _language() {
    const tag = String(this.homey.i18n.getLanguage() || 'en').toLowerCase().slice(0, 2);
    return (tag === 'nb' || tag === 'nn') ? 'no' : tag;
  }

  _name(table, language) {
    return table[language] || table.en;
  }

  async onPairListDevices() {
    const language = this._language();

    let beds = [];
    try {
      beds = this.homey.drivers.getDriver('bed').getDevices();
    } catch (error) {
      this.error('Could not find the bed driver', error.message);
    }

    // Without this filtering every movement would show up again on each pairing,
    // and a duplicate would drive the same motor as the first one.
    const taken = new Set(this.getDevices().map((device) => String(device.getData().id)));
    const found = [];

    // The group entries first: driving both beds at once is what a voice
    // assistant is usually asked for. With one bed there is no group.
    if (beds.length > 1) {
      for (const movement of MOVEMENTS) {
        const id = `all-beds-${movement}`;
        if (taken.has(id)) continue;
        found.push({
          name: `${this._name(GROUP_PREFIX, language)} ${this._name(MOVEMENT_NAMES[movement], language).toLowerCase()}`,
          data: { id },
          store: { group: true, movement },
        });
      }
    }

    for (const bed of beds) {
      const mac = String(bed.getStoreValue('mac') || bed.getData().id).toUpperCase();
      for (const movement of MOVEMENTS) {
        const id = `${mac}-${movement}`;
        if (taken.has(id)) continue;
        found.push({
          name: `${bed.getName()} ${this._name(MOVEMENT_NAMES[movement], language).toLowerCase()}`,
          data: { id },
          store: { mac, movement },
        });
      }
    }

    this.log(`${beds.length} bed(s) paired, ${found.length} movement device(s) to offer`);
    return found;
  }
}

module.exports = BedMoveDriver;
module.exports.MOVEMENTS = MOVEMENTS;
