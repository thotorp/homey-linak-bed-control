'use strict';

// A device paired under an older app version keeps its old capability list: new
// buttons in the manifest do not appear by themselves.
//
// The migration is as gentle as possible:
//  - Missing capabilities are added, surplus ones removed, incrementally.
//  - A full tear down and rebuild (which resets Insights history for
//    measure_signal_strength and is not atomic if the app dies halfway) is ONLY
//    run when the order is actually wrong afterwards. The order is part of the
//    contract: the buttons are shown in this order in the app.
//
// History: the old variant tore down everything on any deviation, iterated
// getCapabilities() while mutating it, and carried a dead light preservation
// from the onoff days (linak_bed_light is getable:false and has no value to keep).

async function migrateCapabilities(device, required) {
  const before = [...device.getCapabilities()];
  const missing = required.filter((capability) => !before.includes(capability));
  const obsolete = before.filter((capability) => !required.includes(capability));

  if (missing.length || obsolete.length) {
    device.log(`Migrating capabilities: +[${missing.join(', ')}] -[${obsolete.join(', ')}]`);
    for (const capability of obsolete) {
      await device.removeCapability(capability).catch((error) =>
        device.error(`Could not remove ${capability}`, error.message));
    }
    for (const capability of missing) {
      await device.addCapability(capability).catch((error) =>
        device.error(`Could not add ${capability}`, error.message));
    }
  }

  const after = [...device.getCapabilities()];
  if (after.join('|') === required.join('|')) {
    return missing.length + obsolete.length > 0;
  }

  // The order is wrong (typically: a new button ended up last instead of in its
  // place). addCapability always appends at the end, so the only way to the right
  // order is to rebuild the list.
  device.log('Rebuilding the capability order');
  for (const capability of after) {
    await device.removeCapability(capability).catch((error) =>
      device.error(`Could not remove ${capability}`, error.message));
  }
  for (const capability of required) {
    await device.addCapability(capability).catch((error) =>
      device.error(`Could not add ${capability}`, error.message));
  }
  return true;
}

module.exports = { migrateCapabilities };
