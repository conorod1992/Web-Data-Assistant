// The supported HA versions validate this shared set in the live test matrix.
// Never suggest a type based on a name alone when its unit contradicts it.
import units from "./units.json" with { type: "json" };

export const normalizeUnit = (unit) =>
  unit.trim().replace(/^kwh$/, "kWh").replace(/^kph$/, "km/h").replaceAll("µ", "μ").replace("º", "°").replace(/^m3$/, "m³").replace(/^m2$/, "m²");
const currency =
  /^(?:(?:EUR|GBP|USD|CAD|AUD|NZD|HKD|SGD|MXN|TWD|JPY|CNY|INR|KRW|RUB|TRY|THB|UAH|ILS|VND|PHP|CHF|NOK|SEK|DKK|PLN|ZAR|kr|zł|p)|\p{Sc})(?:\/\S+)?$/u;
export const isPrice = (unit) => currency.test(unit);
export const classes = [
  ["temperature", "Temperature"],
  ["humidity", "Humidity"],
  ["atmospheric_pressure", "Atmospheric pressure"],
  ["pressure", "Pressure"],
  ["power", "Power"],
  ["apparent_power", "Apparent power"],
  ["reactive_power", "Reactive power"],
  ["power_factor", "Power factor"],
  ["energy", "Energy"],
  ["voltage", "Voltage"],
  ["current", "Current"],
  ["frequency", "Frequency"],
  ["battery", "Battery"],
  ["signal_strength", "Signal strength"],
  ["illuminance", "Illuminance"],
  ["moisture", "Moisture"],
  ["wind_speed", "Wind speed"],
  ["speed", "Speed"],
  ["distance", "Distance"],
  ["duration", "Duration"],
  ["precipitation", "Precipitation"],
  ["precipitation_intensity", "Precipitation intensity"],
  ["data_rate", "Data rate"],
  ["weight", "Weight"],
  ["volume", "Volume"],
  ["volume_flow_rate", "Volume flow rate"],
  ["carbon_dioxide", "Carbon dioxide"],
  ["carbon_monoxide", "Carbon monoxide"],
  ["pm1", "PM1"],
  ["pm25", "PM2.5"],
  ["pm10", "PM10"],
];

export const statistics = {
  measurement: "Measurement",
  measurement_angle: "Angle measurement",
  total: "Total",
  total_increasing: "Total increasing",
};

// Show the user's HA preference as a reference. Only the site determines the parser.
export function numberExample(locale) {
  const examples = {
    comma_decimal: "12,345.67",
    decimal_comma: "12.345,67",
    space_comma: "12 345,67",
    quote_decimal: "12’345.67",
    none: "12345.67",
  };
  return examples[locale?.number_format] || new Intl.NumberFormat(locale?.language).format(12345.67);
}

// Keep this ordered selection in sync with _TOKEN in values.py.
export function numbersIn(text) {
  const tokens = String(text).slice(0, 4096 + 256).matchAll(
    /(?:(?<!\d)−\s*|(?:^|(?<=[:=(]))\s*[+-]\s*|(?<![\p{L}\p{N}_])-|(?<!\d)\+)?(?:(?:US\$|[£$€¥₹]|(?<![A-Za-z])(?:GBP|USD|EUR|INR|JPY))\s*(?:[-+−]\s*)?)?(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)(?:[.,]\d+)?|\d+(?:[.,]\d+)*|[.,]\d+)(?:[eE][+-]?\d+)?(?:\s*p(?:\/kWh)?(?![\/\w]))?/gu,
  );
  return Array.from(tokens).filter((token) => token.index < 4096).map((token) => token[0].trim());
}

export function needsFormat(row) {
  return (
    row.value_type === "number" &&
    (!row.operation || row.operation === "unique") &&
    row.sample &&
    !row.sample.stored &&
    !["int", "float", "NoneType"].includes(row.sample.value_type) &&
    /\d/.test(row.sample.preview) &&
    (row.number_format || suggestedFormat(row)) === "auto"
  );
}

export function suggestedFormat(row) {
  const sample = row.sample;
  if (!sample || ["int", "float"].includes(sample.value_type)) return "auto";
  const raw = row.number_index == null ? sample.preview : numbersIn(sample.preview)[row.number_index];
  const number = String(raw)
    .match(/[.,]?[0-9][0-9., ]*/)?.[0]
    .trim();
  if (!number) return "auto";
  if (number.includes(".") && number.includes(","))
    return number.lastIndexOf(".") > number.lastIndexOf(",") ? "decimal_dot" : "decimal_comma";
  if (!/^[1-9]\d{0,2}[.,]\d{3}$/.test(number)) {
    if (number.includes("."))
      return number.indexOf(".") === number.lastIndexOf(".") ? "decimal_dot" : "decimal_comma";
    if (number.includes(","))
      return number.indexOf(",") === number.lastIndexOf(",") ? "decimal_comma" : "decimal_dot";
  }
  return /^(GBP|INR|£|₹)(\/|$)/.test(row.unit || "") || /£|₹|GBP|INR/.test(raw) ? "decimal_dot" : "auto";
}

export function suggest(row) {
  const { path, name } = row;
  const unit = normalizeUnit(row.unit || "");
  if (isPrice(unit) || (!unit && /\b(price|tariff)\b/i.test(name)))
    return { deviceClass: "", stateClass: "measurement" };
  const item = row.sample;
  const unitLower = unit.toLowerCase();
  const text = [item?.display_path || path || "", name || "", unit]
    .join(" ")
    .toLowerCase()
    .replaceAll("_", " ")
    .replaceAll("-", " ");

  let deviceClass = "";
  if (/apparent\s*power/.test(text) || /(^|\s)(mva|va|kva)(\s|$)/i.test(unit))
    deviceClass = "apparent_power";
  else if (/reactive\s*power/.test(text) || /(^|\s)(mvar|var|kvar)(\s|$)/i.test(unit))
    deviceClass = "reactive_power";
  else if (/power\s*factor/.test(text)) deviceClass = "power_factor";
  else if (
    /temperature|\btemp\b|dew\s*point|feels\s*like/.test(text) ||
    ["°c", "°f", "k"].includes(unitLower)
  )
    deviceClass = "temperature";
  else if (/humidity/.test(text)) deviceClass = "humidity";
  else if (/battery/.test(text) && (unit === "%" || !unit)) deviceClass = "battery";
  else if (/(atmospheric|barometric|sea\s*level)/.test(text) && /pressure/.test(text))
    deviceClass = "atmospheric_pressure";
  else if (/pressure/.test(text) || /^(mbar|cbar|bar|mpa|pa|hpa|kpa|inhg|psi)$/i.test(unit))
    deviceClass = "pressure";
  else if (/voltage|\bvolt\b/.test(text) || /^(mv|v|kv)$/i.test(unit)) deviceClass = "voltage";
  else if (/electric\s*current|amperage|\bamps?\b/.test(text) || /^(ma|a|ka)$/i.test(unit))
    deviceClass = "current";
  else if (/frequency/.test(text) || /^(mhz|hz|khz|ghz)$/i.test(unit)) deviceClass = "frequency";
  else if (
    /\benergy\b|power\s*consumption|electricity\s*consumption/.test(text) ||
    /^(mwh|wh|kwh|gwh|j|kj|mj|gj)$/i.test(unit)
  )
    deviceClass = "energy";
  else if (/\bpower\b/.test(text) || /^(mw|w|kw|mw|gw)$/i.test(unit)) deviceClass = "power";
  else if (/wind\s*speed/.test(text)) deviceClass = "wind_speed";
  else if (/\bspeed\b/.test(text) || /^(m\/s|km\/h|mph|kn)$/i.test(unit)) deviceClass = "speed";
  else if (/rssi|signal\s*strength/.test(text) || /^(db|dbm)$/i.test(unit))
    deviceClass = "signal_strength";
  else if (/illuminance|\blux\b/.test(text) || /^lx$/i.test(unit)) deviceClass = "illuminance";
  else if (/moisture/.test(text)) deviceClass = "moisture";
  else if (/precipitation\s*(rate|intensity)|rain\s*rate/.test(text) || /^(mm\/h|in\/h)$/i.test(unit))
    deviceClass = "precipitation_intensity";
  else if (/precipitation|rainfall/.test(text)) deviceClass = "precipitation";
  else if (/data\s*rate|bitrate|bandwidth/.test(text) || /(bit|byte)s?\/s$/i.test(unit))
    deviceClass = "data_rate";
  else if (/\bdistance\b/.test(text)) deviceClass = "distance";
  else if (/duration|elapsed/.test(text)) deviceClass = "duration";
  else if (/\bweight\b/.test(text)) deviceClass = "weight";
  else if (/flow\s*rate/.test(text)) deviceClass = "volume_flow_rate";
  else if (/\bvolume\b/.test(text) && /^(ml|l|m³|ft³|gal)$/i.test(unit)) deviceClass = "volume";
  else if (/carbon\s*dioxide|\bco2\b/.test(text)) deviceClass = "carbon_dioxide";
  else if (/carbon\s*monoxide|\bco\b/.test(text)) deviceClass = "carbon_monoxide";
  else if (/\bpm2[._ ]?5\b/.test(text)) deviceClass = "pm25";
  else if (/\bpm10\b/.test(text)) deviceClass = "pm10";
  else if (/\bpm1\b/.test(text)) deviceClass = "pm1";

  if (unit && deviceClass && !units[deviceClass].includes(unit)) deviceClass = "";
  const totalWords = /\b(total|cumulative|lifetime|meter|consumed|consumption)\b/.test(text);
  const netWords = /\b(net|balance)\b/.test(text);
  let stateClass = "";
  if (["energy", "volume"].includes(deviceClass) && totalWords) stateClass = "total_increasing";
  else if (["energy", "volume"].includes(deviceClass) && netWords) stateClass = "total";
  else if (deviceClass && !["energy", "volume", "precipitation"].includes(deviceClass))
    stateClass = "measurement";

  return { deviceClass, stateClass };
}

export function resolved(row) {
  if (row.value_type !== "number") return {};
  const hint = suggest(row);
  const choice = (key, auto) =>
    row[key] === "none" ? undefined : !row[key] || row[key] === "auto" ? auto : row[key];
  const device = choice("device_class", row.unit?.trim() ? hint.deviceClass : "");
  const state = choice("state_class", (device || "") === hint.deviceClass ? hint.stateClass : "");
  return { ...(device ? { device_class: device } : {}), ...(state ? { state_class: state } : {}) };
}
