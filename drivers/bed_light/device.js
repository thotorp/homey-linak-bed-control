'use strict';

const Homey = require('homey');

class BedLightDevice extends Homey.Device {
  async onInit() {
    // The MAC ties the light to the bed. The device's own id is "<mac>-light",
    // but store is what the bed itself uses, so the lookup is identical.
    this._mac = String(this.getStoreValue('mac') || '').toUpperCase();

    // The group light has no MAC. It controls all the beds, like "Both beds"
    // does, and is the only device here that survives a bed being deleted.
    this._group = Boolean(this.getStoreValue('group'));

    this.registerCapabilityListener('onoff', (value) => this.setLight(value));

    if (this._group) {
      await this.syncFromBed();
      await this.setAvailable().catch(() => {});
      this.log(`Group light ready, following ${this._beds().length} bed(s)`);
      return;
    }

    const bed = this._bed();
    if (bed) {
      // The bed does not report the light status, and the button is not
      // readable. This is the last commanded state, the same source the Flow
      // condition uses.
      await this.setCapabilityValue('onoff', Boolean(bed.lightIsOn())).catch(() => {});
      await this.setAvailable().catch(() => {});
      this.log(`Bed light ready, following ${bed.getName()} (${this._mac})`);
    } else {
      // The bed may have been deleted while the light device remains. Then the
      // switch here is just decoration, and it should say so instead of failing
      // on every press.
      await this.bedGone();
    }
  }

  // The bed that owns the light. Looked up on demand instead of kept in a
  // reference: the device can be deleted and paired again while this one lives.
  _bed() {
    try {
      return this.homey.drivers.getDriver('bed').getDevices().find((device) =>
        String(device.getStoreValue('mac') || device.getData().id).toUpperCase() === this._mac) || null;
    } catch (error) {
      return null;
    }
  }

  // All the beds. Only the group light uses this.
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

    // The bed does the whole BLE job: queue, linger, bonding and reconnection
    // live there. This is a pure pass-through, deliberately.
    await bed.setLight(Boolean(on));
    await this.setAvailable().catch(() => {});
    return true;
  }

  // The beds run at the same time, like "Both beds" does: each bed has its own
  // queue in the proxy. One bed that fails must not stop the other from
  // switching, but the error has to surface, or the switch is lying.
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
      this.error(`Group light: ${failed.length} of ${beds.length} beds did not answer`);
      // The state is split now, and "all on" is false. Read it from the beds.
      await this.syncFromBed();
    }
    return true;
  }

  // Called from the bed when the light is set somewhere else: the bed's own
  // button, a Flow card or "Both beds". Without this the switch here would be
  // lying, and so would Google Home.
  //
  // The group light ignores the value it gets: one bed says nothing about the
  // other. It reads all the beds and is on only when each one is on.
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
    // The group light does not die because one bed disappears, only when all do.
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
