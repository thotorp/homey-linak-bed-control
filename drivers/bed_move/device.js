'use strict';

const Homey = require('homey');

class BedMoveDevice extends Homey.Device {
  async onInit() {
    this._mac = String(this.getStoreValue('mac') || '').toUpperCase();
    this._group = Boolean(this.getStoreValue('group'));
    this._movement = String(this.getStoreValue('movement') || '');

    // The switch is never on at startup: nothing is moving when the app starts,
    // and a switch left on by a restart would claim a motor is running.
    await this.setCapabilityValue('onoff', false).catch(() => {});
    this.registerCapabilityListener('onoff', (value) => this.setRunning(value));

    if (!this._beds().length) {
      await this.bedGone();
      return;
    }

    await this.setAvailable().catch(() => {});
    this.log(`Movement switch ready: ${this._movement}${this._group ? ' (all beds)' : ` (${this._mac})`}`);
  }

  // The beds this switch drives. One for a per-bed switch, all of them for the
  // group. Looked up when needed rather than held in a reference: a bed can be
  // deleted and paired again while this device lives on.
  _beds() {
    let beds = [];
    try {
      beds = this.homey.drivers.getDriver('bed').getDevices();
    } catch (error) {
      return [];
    }
    if (this._group) return beds;
    return beds.filter((bed) => String(bed.getStoreValue('mac') || bed.getData().id).toUpperCase() === this._mac);
  }

  async setRunning(on) {
    const beds = this._beds();
    if (!beds.length) {
      await this.bedGone();
      throw new Error(this._group
        ? 'No beds have been added yet.'
        : 'The bed this switch belongs to is no longer paired.');
    }

    if (!on) return this._stop(beds);
    return this._start(beds);
  }

  // Off means stop, which is the whole reason a switch is honest here. The
  // switch is already off by the time this runs, and _start will not turn it
  // back on, because its own movement resolves as soon as the stop lands.
  async _stop(beds) {
    await Promise.allSettled(beds.map((bed) => bed.stopMovement()));
    this.log(`${this._movement}: stopped from the switch`);
    return true;
  }

  // The movement is bounded by the bed's own maxRunSeconds setting, so a switch
  // that nobody turns off still cannot drive a motor past that. pressMotor
  // resolves when the movement ends, whichever way it ended, and the switch
  // follows it back to off.
  async _start(beds) {
    this.log(`${this._movement}: started from the switch`);
    try {
      // 'flat' is not a motor: it is a timed run of both sections down, which
      // the bed owns together with the setting that says how long.
      await Promise.allSettled(beds.map((bed) => (this._movement === 'flat'
        ? bed.goFlat()
        : bed.pressMotor(this._movement))));
      await this.setAvailable().catch(() => {});
    } finally {
      await this.setCapabilityValue('onoff', false).catch(() => {});
    }
    return true;
  }

  async bedGone() {
    await this.setCapabilityValue('onoff', false).catch(() => {});
    const message = this._group
      ? 'No beds have been added.'
      : 'The bed this switch belongs to is no longer paired.';
    await this.setUnavailable(message).catch(() => {});
  }
}

module.exports = BedMoveDevice;
