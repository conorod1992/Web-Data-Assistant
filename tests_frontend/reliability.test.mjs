import cases from "../tests/reading_cases.json" with { type: "json" };
import test from "node:test";
import assert from "node:assert/strict";
import { advice, infer } from "../frontend/guidance.js";
import { Draft, asEntity } from "../frontend/draft.js";
import {
  suggest,
  resolved,
  classes,
  normalizeUnit,
  suggestedFormat,
  numberExample,
  numbersIn,
} from "../frontend/metadata.js";
import units from "../frontend/units.json" with { type: "json" };

test("currency per unit outranks consumption words, with explicit choices preserved", () => {
  for (const name of [
    "Energy price",
    "Power price",
    "Electricity tariff",
    "Total gas cost",
    "Water charges",
    "Diesel",
    "Energy",
    "Temperature",
  ]) {
    for (const unit of ["EUR/kWh", "GBP", "USD/gal", "€/m³", "₹/L", "CHF", "$", "NOK/MWh"]) {
      const row = { name, unit, value_type: "number" };
      assert.deepEqual(resolved(row), { state_class: "measurement" });
      assert.deepEqual(resolved({ ...row, state_class: "none" }), {});
      assert.deepEqual(resolved({ ...row, device_class: "energy" }), { device_class: "energy" });
    }
  }
  assert.deepEqual(resolved({ name: "Total energy", value_type: "number", unit: "kWh" }), {
    device_class: "energy",
    state_class: "total_increasing",
  });
  assert.equal(suggest({ name: "Humidity", unit: "°F" }).deviceClass, "temperature");
  assert.deepEqual(suggest({ name: "Power", unit: "kg" }), { deviceClass: "", stateClass: "" });
  assert.equal(suggest({ name: "Volume", unit: "%" }).deviceClass, "");
  assert.equal(suggest({ name: "Total volume", unit: "m³" }).stateClass, "total_increasing");
});

test("inference never submits a device type incompatible with the supplied unit", () => {
  assert.deepEqual(
    Object.keys(units),
    classes.map(([key]) => key),
  );
  const all = new Set([...Object.values(units).flat(), "µg/m³", "EUR/kWh", "anything", "°", ""]);
  for (const name of [
    ...classes.map(([, label]) => label),
    "Total",
    "Power factor",
    "Net volume",
    "PM2.5",
    "Total wind speed",
  ]) {
    for (const unit of all) {
      const row = { value_type: "number", unit, name, key: "x" };
      const entity = asEntity(row);
      if (entity.device_class)
        assert.ok(units[entity.device_class].includes(normalizeUnit(unit)), JSON.stringify(entity));
      if (["volume", "energy"].includes(entity.device_class))
        assert.notEqual(entity.state_class, "measurement");
      else if (entity.state_class) assert.equal(entity.state_class, "measurement");
    }
  }
  assert.equal(asEntity({ key: "x", name: "PM2.5", value_type: "number", unit: "µg/m³" }).unit, "μg/m³");
});

test("format suggestions only use separator evidence or a displayed regional convention", () => {
  for (const [text, unit, fmt] of [
    ["£999", "GBP", "decimal_dot"],
    ["₹1,23,456", "INR", "decimal_dot"],
    ["£1,049", "GBP", "decimal_dot"],
    ["GBP 12.99", "GBP", "decimal_dot"],
    ["12 µg/m³", "μg/m³", "auto"],
    ["-€0.25/kWh", "EUR/kWh", "decimal_dot"],
    ["£.99", "GBP", "decimal_dot"],
    ["€,05", "EUR", "decimal_comma"],
    ["€0.25/kWh", "EUR/kWh", "decimal_dot"],
    ["0.25 EUR/kWh", "EUR/kWh", "decimal_dot"],
    ["€0,25/kWh", "EUR/kWh", "decimal_comma"],
    ["1,234.56", "", "decimal_dot"],
    ["1.234,56", "", "decimal_comma"],
    ["1.234.567", "", "decimal_comma"],
    ["9.87 kWh", "kWh", "decimal_dot"],
    ["12.345 kWh", "kWh", "auto"],
    ["14.6°", "", "decimal_dot"],
    ["21", "", "auto"],
  ]) {
    const sample = { preview: text };
    const row = infer(sample);
    assert.equal(row.value_type, "number", text);
    assert.equal(row.unit, unit, text);
    assert.equal(suggestedFormat({ ...row, sample }), fmt, text);
  }
  assert.equal(suggestedFormat({ sample: { preview: "none" } }), "auto");
  assert.equal(infer({ preview: "ABC12" }).value_type, "text");
  assert.equal(infer({ preview: "-£-12.00" }).value_type, "text");
  assert.equal(suggestedFormat({ sample: { preview: "£999" } }), "decimal_dot");
  const old = new Draft("edit", {
    entry_id: "a",
    source_type: "json",
    entities: [
      {
        key: "old",
        name: "Old",
        path: "/temp",
        value_type: "text",
        device_class: "temperature",
      },
    ],
  });
  assert.equal(old.entities()[0].value_type, "number");
  assert.deepEqual(infer({ preview: "Open now" }).off_words, ["Closed now"]);
  assert.equal(
    asEntity({ key: "x", name: "Fee", value_type: "number", sample: { preview: "9.87" } }).number_format,
    "decimal_dot",
  );
});

test("correction advice uses the backend category even if a key resembles an HTTP failure", () => {
  for (const [code, raw, pattern] of [
    ["missing_reading", "Object key '401' was not found", /reading again/],
    ["number", "503", /number format/],
    ["timestamp", "Date", /time format/],
    ["date", "", /date order/],
    ["boolean", "", /words/],
    ["binary", "", /words/],
    ["text", "", /single/],
    ["invalid_unit", "", /unit/],
    ["settings", "", /settings/],
    ["source_changed", "", /Reopen/],
    [undefined, "The selected value is null.", /empty/],
    [undefined, "Choose a valid unit for power", /unit/],
    [undefined, "Object key 'gust' was not found", /reading again/],
  ])
    assert.match(advice(raw, code), pattern);
});

test("existing metadata stays opted out when editing a price and switching types omits stale options", () => {
  const source = {
    source_name: "Service",
    source_type: "json",
    entry_id: "one",
    url: "https://example.test",
    entities: [
      { key: "price", name: "Energy price", path: "/a", unit: "EUR/kWh", value_type: "number" },
    ],
  };
  source.base_revision = "r1";
  const draft = new Draft("edit", source);
  assert.equal(new Draft("duplicate", source).message().base_revision, undefined);
  assert.equal(new Draft("repair", source, { key: "price" }).message().base_revision, "r1");
  assert.equal(draft.message().base_revision, "r1");
  draft.append = true;
  assert.equal(draft.message().base_revision, "r1");
  assert.deepEqual(draft.entities(), source.entities);
  const row = {
    key: "x",
    name: "Open",
    on_words: [" Open now ", " "],
    off_words: ["Sold out"],
    time_format: "unix_ms",
    date_format: "month_first",
  };
  const plain = { key: "x", name: "Open" };
  const convert = (value_type) => asEntity({ ...row, value_type });
  assert.deepEqual(convert("text"), { ...plain, value_type: "text" });
  assert.deepEqual(convert("boolean"), {
    ...plain,
    value_type: "boolean",
    on_words: ["Open now"],
    off_words: ["Sold out"],
  });
  assert.deepEqual(convert("timestamp"), { ...plain, value_type: "timestamp", time_format: "unix_ms" });
  assert.deepEqual(convert("date"), { ...plain, value_type: "date", date_format: "month_first" });
  assert.equal(asEntity({ ...plain, value_type: "date", date_format: "iso" }).date_format, undefined);
  assert.equal(
    asEntity({ ...plain, value_type: "timestamp", time_format: "auto" }).time_format,
    undefined,
  );
});

test("number choices preserve signs, ranges and complete boundary tokens", () => {
  assert.deepEqual(numbersIn("Balance: − 12.99"), ["− 12.99"]);
  assert.deepEqual(numbersIn("Balance: - 12.99"), ["- 12.99"]);
  assert.deepEqual(numbersIn("Balance: £- 12.99"), ["£- 12.99"]);
  assert.deepEqual(numbersIn("Range 10 - 15"), ["10", "15"]);
  assert.deepEqual(numbersIn("x".repeat(4094) + "12.99 then 20"), ["12.99"]);
  assert.deepEqual(numbersIn("x".repeat(4096) + "12.99"), []);
});

test("common units, price qualifiers and stored conversion choices", () => {
  assert.equal(infer({ preview: "Dec 29, 2026" }).value_type, "date");
  assert.equal(infer({ preview: "Tue, 29 Dec 2026 14:30:00 GMT" }).value_type, "timestamp");
  assert.equal(numberExample({ number_format: "space_comma" }), "12 345,67");
  assert.deepEqual(numbersIn("Now 1 234,56, previously 2 345,67"), ["1 234,56", "2 345,67"]);
  assert.deepEqual(numbersIn("Was 31p/kWh, now 25.3 p/kWh"), ["31p/kWh", "25.3 p/kWh"]);
  assert.match(advice("Redirected request denied (HTTP 401)."), /final address/);
  assert.match(advice("Redirected request denied (HTTP 403)."), /final address/);
  assert.match(advice("Unsafe redirect blocked"), /final address/);
  assert.match(advice("Unsafe redirect blocked. Destination origin: https://site.test"), /site\.test/);
  assert.doesNotMatch(advice("Unsafe redirect blocked. Destination origin: https://site.test/private"), /private/);
  for (const [preview, unit] of [
    ["US$12.99", "USD"],
    ["12 m3", "m³"],
    ["14.6 ºC", "°C"],
    ["12,99 zł", "zł"],
    ["129 kr", "kr"],
    ["28.5p", "p"],
    ["25.3 p/kWh", "p/kWh"],
    ["From £12.99", "GBP"],
    ["£12.99 inc VAT", "GBP"],
  ]) {
    const row = infer({ preview });
    assert.equal(row.value_type, "number", preview);
    assert.equal(row.unit, unit);
    if (preview.includes("£")) assert.equal(row.number_index, 0);
  }
  const draft = new Draft("edit", {
    entry_id: "old",
    source_type: "json",
    entities: [
      {
        key: "x",
        name: "x",
        path: "/x",
        value_type: "number",
        unit: "GBP",
        decimals: 0,
        number_index: 0,
        pence: true,
      },
    ],
  });
  const entity = draft.entities()[0];
  assert.equal(entity.decimals, 0);
  assert.equal(entity.number_index, 0);
  assert.equal(entity.pence, true);
});

for (const [preview, tokens, , unit] of cases) {
  test("shared reading fixture " + preview, () => {
    assert.deepEqual(numbersIn(preview), tokens);
    if (unit) {
      const row = infer({ preview });
      assert.equal(row.value_type, "number");
      assert.equal(row.unit, unit);
    }
  });
}
