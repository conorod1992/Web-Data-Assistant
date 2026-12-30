// Friendly labels and suggestions for new readings only. Keep the original
// pointers, values and user overrides intact. HA remains the conversion authority.
import { part } from "./draft.js";
import { isPrice, normalizeUnit, suggestedFormat } from "./metadata.js";

export function words(name) {
  return name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/^./, (c) => c.toUpperCase());
}

export function readingLabel(path) {
  const segments = path.split("/").slice(1).map(part);
  const label = (s) => (/^\d{1,6}$/.test(s) ? "Item " + (Number(s) + 1) : words(s));
  const title = label(segments.pop() || "Reading");
  const location = segments.map(label).join(" › ");
  return { title, location };
}

const priceSymbols = new Map([
  ["£", "GBP"],
  ["€", "EUR"],
  ["₹", "INR"],
]);
const quantities = new Map([
  ["°C", "Temperature"],
  ["°F", "Temperature"],
  ["%", "Percentage"],
  ["kWh", "Energy"],
  ["Wh", "Energy"],
  ["kW", "Power"],
  ["W", "Power"],
  ["V", "Voltage"],
  ["A", "Current"],
  ["km/h", "Speed"],
  ["mph", "Speed"],
  ["m/s", "Speed"],
  ["hPa", "Pressure"],
  ["mm", "Rainfall"],
  ["kg", "Weight"],
  ["m³", "Volume"],
  ["m²", "Area"],
  ["μg/m³", "Concentration"],
  ["GBP", "Price"],
  ["EUR", "Price"],
  ["USD", "Price"],
  ["$", "Price"],
]);

export function infer(sample) {
  const text = sample.preview.trim().replace(/^US\$/, "USD");
  if (["int", "float"].includes(sample.value_type)) return { value_type: "number" };
  if (/^(?:(?:From|Now)\s+)?[£€$¥₹]\s*\d+(?:[.,]\d+)*(?:\s+(?:inc VAT|each))?$/i.test(text) && /From|Now|VAT|each/i.test(text))
    return { ...infer({ preview: text.replace(/^(?:From|Now)\s+|\s+(?:inc VAT|each)$/gi, "") }), number_index: 0 };
  if (/^(open|closed) now$/i.test(text))
    return { value_type: "binary", label: "Status", on_words: ["Open now"], off_words: ["Closed now"] };
  if (/^(on|off|open|closed|true|false|yes|no|active|inactive)$/i.test(text))
    return { value_type: "binary", label: "Status" };
  if (/^(?:\d{1,2} [A-Za-z]+|[A-Za-z]+ \d{1,2},) \d{4}$/.test(text) && Number.isFinite(Date.parse(text)))
    return { value_type: "date", label: "Date" };
  if (/^(?:[A-Za-z]{3}, )?\d{1,2} [A-Za-z]{3} \d{4} \d\d:\d\d/.test(text))
    return { value_type: "timestamp", label: "Time" };
  if (/^\d{4}-\d\d-\d\d$/.test(text)) return { value_type: "date", label: "Date" };
  if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?$/.test(text))
    return { value_type: "timestamp", label: "Time" };
  // No guesses about currency zones, Celsius vs Fahrenheit or ambiguous separators.
  const amount = /^([−+-])?\s*(\p{Sc}|[A-Z]{3})?\s*([−+-])?(\d[\d.,\s]*\d|[.,]?\d+)\s*(\S*)$/u.exec(
    text,
  );
  if (!amount || (amount[1] && amount[3]) || /^0\d/.test(amount[4])) return { value_type: "text" };
  const [, , prefix, , , suffix] = amount;
  if (prefix && (!isPrice(prefix) || (suffix && !suffix.startsWith("/")))) return { value_type: "text" };
  const rawUnit = prefix || suffix;
  const currency = priceSymbols.get(rawUnit) || rawUnit;
  // A degree sign alone doesn't establish Celsius or Fahrenheit.
  if (suffix === "°") return { value_type: "number", label: "Temperature", unit: "" };
  const unit = normalizeUnit(currency + (prefix ? suffix : ""));
  if (unit && !quantities.has(unit) && !isPrice(unit)) return { value_type: "text" };
  if (
    !unit &&
    (/^[+-]?\d{9,}$/.test(text) ||
      !/^[−+-]?(?:\d+(?:[.,]\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d{1,3}(?:\s\d{3})+(?:[.,]\d+)?)$/.test(
        text,
      ))
  )
    return { value_type: "text" };
  return { value_type: "number", unit, label: isPrice(unit) ? "Price" : quantities.get(unit) };
}

export function suggestReading(row) {
  const { label, ...defaults } = infer(row.sample);
  Object.assign(row, defaults);
  if (row.value_type === "number") row.number_format = suggestedFormat(row);
  if (!row.name) row.name = label || "Reading";
}

// Use only complete, unmodified scalar samples as keys. A list preview can
// omit rows, so the backend still enforces a unique match on the full response.
export function listChoices(result) {
  const lists = [];
  for (const { path } of result.arrays || []) {
    const records = new Map();
    const prefix = path + "/";
    for (const sample of result.values) {
      if (!sample.path.startsWith(prefix)) continue;
      const match = /^(\d+)(\/[^/]+)$/.exec(sample.path.slice(prefix.length));
      if (!match) continue;
      const [, index, field] = match;
      if (!records.has(index)) records.set(index, new Map());
      records.get(index).set(field, sample);
    }
    const rows = [...records.values()];
    const keys = [];
    if (!rows.length) continue;
    for (const [field] of rows[0]) {
      const keysForField = rows.map((row) => row.get(field));
      const values = keysForField.map((key) => key?.preview);
      if (keysForField.every((key) => key?.filterable) && new Set(values).size === rows.length)
        keys.push(field);
    }
    if (keys.length && rows[0].size > 1) {
      keys.sort((a, b) => rank(a) - rank(b));
      lists.push({ path, rows, keys });
    }
  }
  return lists;
}
const rank = (name) => (/^\/(name|city|location|title|station)$/i.test(name) ? 0 : 1);

const remedies = new Map([
  ["source_changed", "This source changed. Reopen it from Sources before saving your changes."],
  ["missing_reading", "The site may have changed. Find the reading again or choose a different one."],
  [
    "invalid_unit",
    "The unit doesn’t match the reading type. Check the unit or change the type in Reading options.",
  ],
  [
    "number",
    "We couldn’t read this number. Check the unit and choose the right number format in Reading options.",
  ],
  ["date", "Check the date order in Reading options or keep the original text."],
  [
    "timestamp",
    "Check the time format in Reading options. Include a time zone offset when the clocks change.",
  ],
  ["binary", "Check the words for on and off in Reading options, or keep the original text."],
  ["settings", "Check this reading’s settings. Open the details to see what needs changing."],
  ["text", "Choose a single reading or group the data in the full editor."],
]);
export function advice(reason, code) {
  if (code === "boolean") code = "binary";
  if (/^Redirected request denied \(HTTP 40[13]\)/.test(reason))
    return "After a redirect, private details stayed with the original site. Verify the destination in Technical details and enter the final address directly.";
  if (/^Unsafe redirect blocked\. Destination origin: https?:\/\/[^\s/?#@]+$/.test(reason))
    return reason + " — check the final address before reconnecting.";
  if (/^(unsafe redirect|too many redirects)/i.test(reason))
    return "The site redirected the request. Check the final address before reconnecting.";
  if (remedies.has(code)) return remedies.get(code);
  if (/is null/i.test(reason))
    return "This reading is empty. Home Assistant will check again on the next update.";
  if (/valid unit|unit .*device class/i.test(reason)) return remedies.get("invalid_unit");
  if (/(object key|array item|attribute).*not found/i.test(reason))
    return remedies.get("missing_reading");
  if (/\b401\b|unauthorized/i.test(reason))
    return "The service didn’t accept your sign-in details. Check your access key and any sign-in requirements.";
  if (/\b403\b|forbidden/i.test(reason))
    return "The website denied access. Check your permissions. Some sites block Home Assistant.";
  if (/\b404\b/i.test(reason))
    return "This page may have moved. Copy the address again from your browser.";
  if (/\b429\b/.test(reason))
    return "The service is receiving too many requests. Wait before trying again, then increase the update interval.";
  if (/\b5\d\d\b|timed? out|timeout/i.test(reason))
    return "The website is taking too long to respond or is temporarily unavailable. Wait a moment and try again.";
  if (/number|decimal|currency/i.test(reason)) return remedies.get("number");
  if (/time zone|timestamp/i.test(reason)) return remedies.get("timestamp");
  if (/expected a date/i.test(reason)) return "Use a date like 2026-12-29 or keep the original text.";
  if (/on\/off/i.test(reason)) return remedies.get("binary");
  if (/selector|match|path|missing/i.test(reason)) return remedies.get("missing_reading");
  if (/json/i.test(reason))
    return "This link may be a web page. Check the address or go back and choose a website.";
  return "Check the address and connection settings, then try again.";
}

export function displayValue(type, value) {
  if (type !== "binary") return value;
  if (value === "True") return "On";
  if (value === "False") return "Off";
  return value;
}

export function timingError(form) {
  const valid = (n, max) => Number.isInteger(Number(n)) && +n >= 1 && +n <= max;
  if (!valid(form.scan_interval, 1440)) return "Choose a whole number of minutes from 1 to 1440.";
  if (
    form.failure_mode !== "unavailable" &&
    form.max_stale_minutes &&
    !valid(form.max_stale_minutes, 525600)
  )
    return "Choose an age from 1 to 525600 minutes or clear it for no limit.";
  return "";
}

export function timeLabel(iso, now = Date.now()) {
  const delta = now - Date.parse(iso);
  if (!Number.isFinite(delta)) return "Never";
  if (delta < 60000) return "Just now";
  if (delta < 3600000) return Math.floor(delta / 60000) + " min ago";
  if (delta < 86400000) return Math.floor(delta / 3600000) + " h ago";
  return new Date(iso).toLocaleString();
}

export function nextCheck(source, now = Date.now()) {
  if (Date.parse(source.retry_at) > now)
    return "Rate limited. Next check " + new Date(source.retry_at).toLocaleString();
  const due =
    Date.parse(source.last_checked || source.last_successful_update) + source.scan_interval * 60000;
  if (source.state !== "loaded" || !Number.isFinite(due)) return "";
  const mins = Math.ceil((due - now) / 60000);
  return mins <= 0 ? "Next check due" : "Next check in about " + mins + " min";
}
