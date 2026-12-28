'use strict';

const Homey = require('homey');

class BedLightDevice extends Homey.Device {
  async onInit() {
    // MAC-en knytter lyset til sengen. Enhetens egen id er «<mac>-light», men
    // store er det sengen selv bruker, så oppslaget blir identisk.
    this._mac = String(this.getStoreValue('mac') || '').toUpperCase();

    // Gruppelyset har ingen MAC. Det styrer alle sengene, slik «Begge senger»
    // gjør, og er den eneste enheten her som overlever at en seng slettes.
    this._group = Boolean(this.getStoreValue('group'));

    this.registerCapabilityListener('onoff', (value) => this.setLight(value));

    if (this._group) {
      await this.syncFromBed();
      await this.setAvailable().catch(() => {});
      this.log(`Gruppelys klart — følger ${this._beds().length} seng(er)`);
      return;
    }

    const bed = this._bed();
    if (bed) {
      // Sengen rapporterer ikke lysstatus, og knappen er ikke lesbar. Dette er
      // siste kommanderte tilstand, samme kilde som Flow-betingelsen bruker.
      await this.setCapabilityValue('onoff', Boolean(bed.lightIsOn())).catch(() => {});
      await this.setAvailable().catch(() => {});
      this.log(`Sengelys klar — følger ${bed.getName()} (${this._mac})`);
    } else {
      // Sengen kan være slettet mens lysenheten står igjen. Da er bryteren her
      // bare pynt, og det skal den si i stedet for å feile ved hvert trykk.
      await this.bedGone();
    }
  }

  // Sengen som eier lyset. Slås opp ved behov i stedet for å holdes i en
  // referanse: enheten kan bli slettet og paret på nytt mens denne lever.
  _bed() {
    try {
      return this.homey.drivers.getDriver('bed').getDevices().find((device) =>
        String(device.getStoreValue('mac') || device.getData().id).toUpperCase() === this._mac) || null;
    } catch (error) {
      return null;
    }
  }

  // Alle sengene. Bare gruppelyset bruker denne.
  _beds() {
    try {
      return this.homey.drivers.getDriver('bed').getDevices();
    } catch (error) {
      return [];
    }
  }

  async setLight(on) {
    if (this._group) return this._setGroupLight(on);

    const bed = this._bed();
    if (!bed) {
      await this.bedGone();
      throw new Error('The bed this light belongs to is no longer paired.');
    }

    // Hele BLE-jobben gjøres av sengen: kø, dveling, bonding og gjenoppkobling
    // ligger der. Dette er en ren videresending, med vilje.
    await bed.setLight(Boolean(on));
    await this.setAvailable().catch(() => {});
    return true;
  }

  // Sengene kjøres samtidig, slik «Begge senger» gjør: hver seng har sin egen
  // kø i proxyen. Én seng som feiler skal ikke hindre den andre i å skifte, men
  // feilen skal fram, ellers står bryteren og lyver.
  async _setGroupLight(on) {
    const beds = this._beds();
    if (!beds.length) {
      await this.bedGone();
      throw new Error('No beds have been added yet.');
    }

    const results = await Promise.allSettled(beds.map((bed) => bed.setLight(Boolean(on))));
    await this.setAvailable().catch(() => {});

    const failed = results.filter((result) => result.status === 'rejected');
    if (failed.length === beds.length) throw failed[0].reason;
    if (failed.length) {
      this.error(`Gruppelys: ${failed.length} av ${beds.length} senger svarte ikke`);
      // Tilstanden er delt nå, og «alle på» er usant. Les den av sengene.
      await this.syncFromBed();
    }
    return true;
  }

  // Kalles fra sengen når lyset settes et annet sted: sengens egen knapp, et
  // Flow-kort eller «Begge senger». Uten dette ville bryteren her stått og
  // løyet, og det samme ville Google Home gjort.
  //
  // Gruppelyset ser bort fra verdien det får: én seng sier ingenting om den
  // andre. Det leser alle sengene og er på først når hver av dem er på.
  async syncFromBed(on) {
    if (this._group) {
      const beds = this._beds();
      const alle = beds.length > 0 && beds.every((bed) => bed.lightIsOn());
      await this.setCapabilityValue('onoff', alle).catch(() => {});
      return;
    }
    await this.setCapabilityValue('onoff', Boolean(on)).catch(() => {});
  }

  async bedGone() {
    // Gruppelyset dør ikke av at én seng forsvinner, bare av at alle gjør det.
    if (this._group && this._beds().length) {
      await this.setAvailable().catch(() => {});
      await this.syncFromBed();
      return;
    }

    const norsk = this.homey.i18n.getLanguage() === 'no';
    const message = this._group
      ? (norsk ? 'Ingen senger er lagt til.' : 'No beds have been added.')
      : (norsk ? 'Sengen dette lyset hører til er ikke paret lenger.'
        : 'The bed this light belongs to is no longer paired.');
    await this.setUnavailable(message).catch(() => {});
  }
}

module.exports = BedLightDevice;
