import assert from "node:assert/strict";
import { test } from "node:test";
import { classes, suggest, resolved } from "../frontend/metadata.js";

const examples = [
  ["Window temp", "°C", "temperature"],
  ["Humidity", "%", "humidity"],
  ["Sea_level pressure", "hPa", "atmospheric_pressure"],
  ["Tire", "psi", "pressure"],
  ["Socket", "kW", "power"],
  ["Grid", "kVA", "apparent_power"],
  ["Grid", "var", "reactive_power"],
  ["power_factor", "%", "power_factor"],
  ["Electricity consumption", "kWh", "energy", "total_increasing"],
  ["Mains", "V", "voltage"],
  ["Amperage", "mA", "current"],
  ["Clock", "Hz", "frequency"],
  ["Battery", "%", "battery"],
  ["Router RSSI", "dBm", "signal_strength"],
  ["Sunlight", "lx", "illuminance"],
  ["Soil moisture", "%", "moisture"],
  ["Wind-speed", "m/s", "wind_speed"],
  ["Car", "km/h", "speed"],
  ["Distance", "m", "distance"],
  ["Time elapsed", "s", "duration"],
  ["Rainfall", "mm", "precipitation", ""],
  ["Rain rate", "mm/h", "precipitation_intensity"],
  ["Bandwidth", "Mbit/s", "data_rate"],
  ["Weight", "kg", "weight"],
  ["Volume", "L", "volume", ""],
  ["Flow rate", "L/min", "volume_flow_rate"],
  ["CO2", "ppm", "carbon_dioxide"],
  ["Carbon monoxide", "ppm", "carbon_monoxide"],
  ["PM1", "µg/m³", "pm1"],
  ["PM2.5", "µg/m³", "pm25"],
  ["PM10", "µg/m³", "pm10"],
];

test("every offered numeric class has an example with expected statistics", () => {
  assert.deepEqual(new Set(examples.map((r) => r[2])), new Set(classes.map(([key]) => key)));
  for (const [name, unit, deviceClass, stateClass = "measurement"] of examples) {
    const row = { name, unit, value_type: "number" };
    assert.deepEqual(suggest(row), { deviceClass, stateClass }, name);
    assert.deepEqual(
      resolved(row),
      {
        device_class: deviceClass,
        ...(stateClass && { state_class: stateClass }),
      },
      name,
    );
  }
});

test("inference distinguishes balances, totals and unitless labels", () => {
  for (const [name, unit, device, state] of [
    ["Net energy", "Wh", "energy", "total"],
    ["Meter", "MWh", "energy", "total_increasing"],
    ["Energy", "Wh", "energy", ""],
    ["Battery", "", "battery", "measurement"],
    ["Battery serial", "pcs", "", ""],
    ["Volume level", "%", "", ""],
    ["Gas pressure", "kPa", "pressure", "measurement"],
    ["Humidity", "bar", "", ""],
  ])
    assert.deepEqual(suggest({ name, unit }), { deviceClass: device, stateClass: state }, name);
  assert.deepEqual(resolved({ name: "Temperature", value_type: "number" }), {});
  assert.deepEqual(resolved({ name: "Temperature", unit: "°C", value_type: "text" }), {});
  const row = { name: "Temperature", unit: "K", value_type: "number" };
  assert.deepEqual(resolved({ ...row, device_class: "none" }), {});
  assert.deepEqual(resolved({ ...row, state_class: "none" }), { device_class: "temperature" });
});
