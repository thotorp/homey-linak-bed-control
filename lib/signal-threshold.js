'use strict';

// The threshold for the Bluetooth signal.
//
// Homey makes such cards by itself for standard capabilities, but
// linak_bed_signal had to be a capability of its own to get the Bluetooth icon
// instead of the WiFi icon, and then no thresholds come with it.
//
// The rule is that the card fires on the CROSSING itself, not on every
// measurement below the level. If the bed sits at -90 and the level is -85, you
// should be told once, not every six hours forever.
//
// The level lives in the flow, not in the device: two flows can follow the same
// bed with different levels. So the device keeps the previous value and passes
// both on, and the comparison is done per flow here.

function crossedBelow({ signal, previous } = {}, level) {
  const limit = Number(level);
  if (!Number.isFinite(signal) || !Number.isFinite(limit)) return false;
  if (signal >= limit) return false;

  // The first measurement counts as a crossing: that is when we just learned it is
  // weak. Without this a bed that has always been weak would never say so.
  if (previous === null || previous === undefined) return true;
  if (!Number.isFinite(previous)) return true;

  return previous >= limit;
}

module.exports = { crossedBelow };
