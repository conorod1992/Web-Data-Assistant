// Check what the user actually submits against this installation's HA constants.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { asEntity } from "../frontend/draft.js";
import { classes } from "../frontend/metadata.js";
import units from "../frontend/units.json" with { type: "json" };

const ha = JSON.parse(readFileSync(0, "utf8"));
for (const [device, choices] of Object.entries(units)) {
  for (const unit of choices) assert.ok(ha[device].units.includes(unit), device + " " + unit);
}
const labels = classes.map(([, label]) => label);
const samples = new Set([...Object.values(units).flat(), "µg/m³", "", "EUR/kWh", "GBP", "₹/L"]);
for (const name of [
  ...labels,
  "Total energy",
  "Net volume",
  "Net energy",
  "Power price",
  "Energy price",
]) {
  for (const unit of samples) {
    const reading = asEntity({ name, key: "sample", value_type: "number", unit });
    const { device_class: device, state_class: state } = reading;
    if (device) {
      assert.ok(ha[device].units.includes(reading.unit), JSON.stringify(reading));
      if (state) assert.ok(ha[device].states.includes(state), JSON.stringify(reading));
    }
    if (["EUR/kWh", "GBP", "₹/L"].includes(unit)) {
      assert.equal(device, undefined);
      assert.equal(state, "measurement");
    }
  }
}
console.log("Reading suggestions and statistics match installed HA");
