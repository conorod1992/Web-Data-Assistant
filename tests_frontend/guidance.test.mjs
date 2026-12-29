import test from "node:test";
import assert from "node:assert/strict";
import {
  readingLabel,
  infer,
  suggestReading,
  listChoices,
  timingError,
  advice,
  timeLabel,
  nextCheck,
  displayValue,
} from "../frontend/guidance.js";

test("friendly paths keep location and escaped keys, including the root", () => {
  assert.deepEqual(readingLabel("/forecast/0/windSpeed"), {
    title: "Wind Speed",
    location: "Forecast › Item 1",
  });
  assert.deepEqual(readingLabel("/daily_weather/high~1low"), {
    title: "High/low",
    location: "Daily weather",
  });
  assert.deepEqual(readingLabel(""), { title: "Reading", location: "" });
  assert.deepEqual(readingLabel("/prices/1"), { title: "Item 2", location: "Prices" });
});

test("suggestions recognise familiar readings and avoid inventing units", () => {
  for (const [text, kind, unit] of [
    ["14.6 °C", "number", "°C"],
    ["−12°F", "number", "°F"],
    ["14", "number", ""],
    ["€1.234,56", "number", "EUR"],
    ["£12.99", "number", "GBP"],
    ["$3.25", "number", "$"],
    ["1,5 kWh", "number", "kWh"],
    ["21%", "number", "%"],
    ["4.25 GBP", "number", "GBP"],
    ["2026-01-29", "date"],
    ["2026-07-14T05:30:45Z", "timestamp"],
    ["2026-07-14T12:00+01:00", "timestamp"],
    ["1.234,56 €", "number", "EUR"],
    ["1,234.56", "number", ""],
    ["1.234,56", "number", ""],
    ["1 234,56", "number", ""],
    ["1 23.00", "text"],
    ["1.2.3", "text"],
    ["1.999,00 £", "number", "GBP"],
    ["Closed", "binary"],
    ["true", "binary"],
    ["NO", "binary"],
    ["inactive", "binary"],
    ["012345", "text"],
    ["123456789", "text"],
    ["21 degrees today", "text"],
    ["USD 33", "number", "USD"],
    ["€21 USD", "text"],
    ["€12 kg", "text"],
    ["3 widgets", "text"],
    ["A42", "text"],
    ["1 2", "text"],
    ["3.4.5", "text"],
    ["Unavailable", "text"],
    ["11:45", "text"],
    ["", "text"],
  ]) {
    const result = infer({ preview: text });
    assert.equal(result.value_type, kind, text);
    assert.equal(result.unit, unit, text);
  }
  assert.equal(infer({ preview: "1000000000", value_type: "int" }).value_type, "number");
  const row = { sample: { preview: "Rain" } };
  suggestReading(row);
  assert.equal(row.name, "Reading");
  const other = { name: "My sensor", sample: { preview: "High" } };
  suggestReading(other);
  assert.equal(other.name, "My sensor");
});

test("lists need a complete unique identifier, distinct returned field and usable rows", () => {
  assert.deepEqual(listChoices({ values: [] }), []);
  const values = [];
  for (let i = 0; i < 2; i++)
    for (const [field, preview] of Object.entries({
      id: String(i),
      city: i ? "Galway" : "Dublin",
      area: "Ireland",
      name: "Location " + i,
      raw: "x" + i,
    })) {
      values.push({ path: "/a/" + i + "/" + field, preview, filterable: field !== "raw" });
    }
  values.push(
    { path: "/a/0/nested/child", preview: "outside" },
    { path: "/b/0/id", filterable: true, preview: "ok" },
    { path: "/a/0/optional", filterable: true, preview: "x" },
  );
  const lists = listChoices({ values, arrays: [{ path: "/a" }, { path: "/b" }, { path: "/empty" }] });
  assert.equal(lists.length, 1);
  assert.deepEqual(lists[0].keys, ["/city", "/name", "/id"]);
  assert.equal(lists[0].rows[1].get("/city").preview, "Galway");
});

test("scheduling hints distinguish the last successful update and estimated next attempt", () => {
  const now = Date.parse("2026-01-01T04:00:00Z");
  const ago = (min) => new Date(now - min * 60000).toISOString();
  assert.equal(timeLabel(null, now), "Never");
  assert.equal(timeLabel(ago(0.9), now), "Just now");
  assert.equal(timeLabel(ago(1), now), "1 min ago");
  assert.equal(timeLabel(ago(59), now), "59 min ago");
  assert.equal(timeLabel(ago(60), now), "1 h ago");
  assert.equal(timeLabel(ago(1440), now), new Date(ago(1440)).toLocaleString());
  const s = { state: "loaded", scan_interval: 5, last_successful_update: ago(45) };
  assert.equal(nextCheck(s, now), "Next check due");
  assert.equal(nextCheck({ ...s, last_checked: ago(2) }, now), "Next check in about 3 min");
  assert.equal(nextCheck({ ...s, state: "not_loaded" }, now), "");
  assert.equal(nextCheck({ state: "loaded" }, now), "");
});

test("update intervals and retained age are checked before saving", () => {
  const f = { scan_interval: "5", failure_mode: "keep_last" };
  for (const n of ["", 0, -1, 2.1, 1441]) assert.match(timingError({ ...f, scan_interval: n }), /1440/);
  for (const n of [1, 1440]) assert.equal(timingError({ ...f, scan_interval: n }), "");
  for (const age of ["0", "-1", "1.2", "525601"])
    assert.match(timingError({ ...f, max_stale_minutes: age }), /525600/);
  for (const age of ["", "1", "525600"]) assert.equal(timingError({ ...f, max_stale_minutes: age }), "");
  assert.equal(timingError({ ...f, failure_mode: "unavailable", max_stale_minutes: "bad" }), "");
});

test("recovery guidance is actionable and does not repeat the raw message", () => {
  for (const [reason, expected] of [
    ["401", "access key"],
    ["403", "denied"],
    ["404", "moved"],
    ["number", "unit"],
    ["Missing path", "changed"],
    ["Invalid JSON", "choose a website"],
    ["timeout", "try again"],
    ["429", "too many"],
    ["503", "temporarily unavailable"],
    ["Expected an on/off value", "words for on and off"],
    ["Expected a date", "2026-12-29"],
    ["Expected a timestamp", "time zone"],
    ["Unrecognised value", "address"],
  ]) {
    const hint = advice(reason + " private detail");
    assert.ok(hint.includes(expected));
    assert.ok(!hint.includes("private detail"));
  }
});

test("binary previews use the HA labels without rewriting text", () => {
  assert.equal(displayValue("binary", "True"), "On");
  assert.equal(displayValue("binary", "False"), "Off");
  assert.equal(displayValue("binary", "Open"), "Open");
  assert.equal(displayValue("text", "True"), "True");
});
