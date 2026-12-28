'use strict';

const Homey = require('homey');
const { migrateCapabilities } = require('../../lib/capability-migration');

// Mirrors the buttons of a single bed, but sends to all paired beds.
const MOTOR_CAPABILITIES = Object.freeze({
  linak_bed_both_up: 'bothUp',
  linak_bed_both_down: 'bothDown',
  linak_bed_sit_up: 'sitUp',
  linak_bed_leg_relief: 'legRelief',
  linak_bed_back_up: 'backUp',
  linak_bed_back_down: 'backDown',
  linak_bed_leg_up: 'legUp',
  linak_bed_leg_down: 'legDown',
});

// Same order as on a single bed, but without the connection state, signal
// strength and measure buttons: the group has no radio of its own. All that
// belongs on the beds, where the numbers actually apply.
const REQUIRED_CAPABILITIES = Object.freeze([
  'linak_bed_back_up',
  'linak_bed_back_down',
  'linak_bed_leg_up',
  'linak_bed_leg_down',
  'linak_bed_light',
  'linak_bed_stop',
  'linak_bed_both_up',
  'linak_bed_both_down',
  'linak_bed_sit_up',
  'linak_bed_leg_relief',
]);

class AllBedsDevice extends Homey.Device {
  async onInit() {
    await migrateCapabilities(this, REQUIRED_CAPABILITIES);

    for (const capability of Object.keys(MOTOR_CAPABILITIES)) {
      // pressMotor resolves at the START of the movement, see bed/device.js.
      // Without it the group button would hang until both beds were done (up
      // to 45 s).
      this.registerCapabilityListener(capability, () =>
        this.runOnAll((bed) => bed.pressMotor(MOTOR_CAPABILITIES[capability])));
    }

    this.registerCapabilityListener('linak_bed_stop', () =>
      this.runOnAll((bed) => bed.stopMovement()));

    // Toggles on the group's own remembered state, so both beds are always set
    // ALIKE, even if they differed beforehand.
    this.registerCapabilityListener('linak_bed_light', async () => {
      const next = !this.getStoreValue('lightOn');
      await this.runOnAll((bed) => bed.setLight(next));
      await this.setStoreValue('lightOn', next).catch(() => {});
    });

    this.log('Both beds ready');
  }

  // The positions are done on each bed separately. They run at the same time,
  // like the buttons do: each bed has its own queue in the proxy.
  async goFlat() {
    return this.runOnAll((bed) => bed.goFlat());
  }

  async goToPosition(position) {
    return this.runOnAll((bed) => bed.goToPosition(position));
  }

  _beds() {
    return this.homey.drivers.getDriver('bed').getDevices();
  }


  // Runs on all beds AT THE SAME TIME. The queue in BedProxy is per bed, so two
  // beds do not share a queue: each uses its own connection slot on the proxy.
  //
  // One bed that fails must not stop the other, so we collect the results
  // instead of letting the first rejection tear down the whole call.
  async runOnAll(action) {
    const beds = this._beds();
    // English: the error is shown to the user in Flow cards and on the button,
    // and English is the app's base language.
    if (!beds.length) throw new Error('No beds have been added yet');

    // The group shows no state itself: the beds do, each on its own.
    const results = await Promise.allSettled(beds.map((bed) => action(bed)));

    const failed = results
      .map((result, index) => ({ result, bed: beds[index] }))
      .filter(({ result }) => result.status === 'rejected');

    if (failed.length === beds.length) throw failed[0].result.reason;

    if (failed.length) {
      for (const { result, bed } of failed) {
        this.error(`${bed.getName()} failed`, result.reason && result.reason.message);
      }
      // Partial success is not an error for the user: the other bed moved.
      this.log(`${beds.length - failed.length} of ${beds.length} beds done`);
    }

    return true;
  }

  // --- Flow ---------------------------------------------------------------
  // The Flow cards call the same methods on the group as on a single bed, so the
  // cards can be filtered on both drivers without app.js needing to know which
  // of them it is talking to.

  // With a duration, unlike the buttons: a Flow step must be done when the
  // movement is done, or the next step starts while the bed is halfway. Hence
  // runMotor and not pressMotor here.
  async runMotor(command, durationSeconds, extraOptions = {}) {
    return this.runOnAll((bed) => bed.runMotor(command, durationSeconds, extraOptions));
  }

  async stopMovement() {
    return this.runOnAll((bed) => bed.stopMovement());
  }

  async setLight(on) {
    await this.runOnAll((bed) => bed.setLight(on));
    await this.setStoreValue('lightOn', on).catch(() => {});
    return true;
  }

  // The group's own remembered state, set by both the button and the Flow card.
  // Asking the beds would give an arbitrary answer when they differ.
  lightIsOn() {
    return this.getStoreValue('lightOn') === true;
  }
}

module.exports = AllBedsDevice;
