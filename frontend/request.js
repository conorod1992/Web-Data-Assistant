// Parse a small, explicit subset of shell quoting. No shell, evaluation,
// file reads, substitutions or network activity are involved in importing.
function tokenize(command) {
  const tokens = [];
  let token = "",
    quote = "",
    started = false;
  const text = command.trim().replace(/\\\r?\n/g, " ");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote && c === quote) {
      quote = "";
      continue;
    }
    if (c === "\\" && quote !== "'") {
      if (++i === text.length) throw Error("Incomplete escape.");
      if (quote === '"' && !['"', "\\", "$", "\x60"].includes(text[i])) token += "\\";
      token += text[i];
      started = true;
    } else if (quote) {
      if (quote === '"' && /[$\x60]/.test(c)) throw Error("Substitutions are unsupported.");
      token += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) tokens.push(token);
      token = "";
      started = false;
    } else {
      if (/[;&|<>\x60$]/.test(c)) throw Error("Quote the URL and paste only one literal cURL request.");
      token += c;
      started = true;
    }
  }
  if (quote) throw Error("Close the quoted string.");
  if (started) tokens.push(token);
  return tokens;
}

export function parseCurl(text) {
  const words = tokenize(text);
  if (!/^curl(?:\.exe)?$/i.test(words.shift() || ""))
    throw Error("Start with curl and an HTTP or HTTPS address.");
  let url,
    method,
    payload,
    body_format = "auto";
  const headers = [];
  for (let i = 0; i < words.length; i++) {
    const combined = words[i].match(
      /^(-[XHdA])(.+)$|^(--(?:request|header|url|json|data|data-raw|data-binary|user-agent))=(.*)$/s,
    );
    const flag = combined ? combined[1] || combined[3] : words[i];
    const next = () => {
      if (combined) return combined[2] ?? combined[4];
      if (++i >= words.length) throw Error("Missing option value.");
      return words[i];
    };
    if (flag === "-X" || flag === "--request") {
      method = next().toUpperCase();
    } else if (flag === "-A" || flag === "--user-agent") {
      headers.push(["User-Agent", next()]);
    } else if (flag === "-H" || flag === "--header") {
      const raw = next(),
        split = raw.indexOf(":");
      if (split < 1 || raw.startsWith("@")) throw Error("Paste literal headers in Name: value form.");
      headers.push([raw.slice(0, split).trim(), raw.slice(split + 1).trim()]);
    } else if (["--json", "-d", "--data", "--data-raw", "--data-binary"].includes(flag)) {
      if (payload !== undefined) throw Error("Combine multiple request bodies before importing.");
      payload = next();
      if (payload.startsWith("@") && flag !== "--data-raw")
        throw Error("File references are unsupported.");
      body_format = flag === "--json" ? "json" : "auto";
    } else if (["--compressed", "--location", "-L", "-s", "--silent"].includes(flag)) {
      continue;
    } else if (flag === "--url" || !flag.startsWith("-")) {
      if (url) throw Error("Only one address is supported.");
      url = flag === "--url" ? next() : flag;
    } else {
      throw Error("Unsupported option. Use -X, -H, --url, -d, --data-raw, --data-binary or --json.");
    }
  }
  method ||= payload === undefined ? "GET" : "POST";
  if (!["GET", "POST"].includes(method) || (method === "GET" && payload !== undefined))
    throw Error("Use GET without a body or POST.");
  if (!httpAddress(url)) throw Error("Check the HTTP or HTTPS address.");
  const content = headers.find(([name]) => name.toLowerCase() === "content-type")?.[1] || "";
  if (content)
    body_format = /(?:application\/json|\+json)\b/i.test(content)
      ? "json"
      : /form-urlencoded/i.test(content)
        ? "form"
        : "custom";
  else if (payload && body_format === "auto" && !/^\s*[{[]/.test(payload)) body_format = "form";
  checkedHeaders(headers);
  return { url, method, headers, payload: payload || "", body_format, verify_ssl: true };
}

export function dayLink(value, hass) {
  if (!value.includes("{")) return value;
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: hass?.config?.time_zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const { year, month, day } = Object.fromEntries(
    format.formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  return value
    .replaceAll("{today}", [year, month, day].join("-"))
    .replaceAll("{yyyy}", year)
    .replaceAll("{mm}", month)
    .replaceAll("{dd}", day);
}

export function httpAddress(value) {
  try {
    if (!/^https?:\/\/[^\s{}\\/?#]+(?:[/?#]|$)/i.test(value)) return false;
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol);
  } catch {
    return false;
  }
}

export function checkedHeaders(rows) {
  const keys = new Set(),
    headers = [];
  for (const [raw, value] of rows) {
    const name = raw.trim();
    if (!name && !value) continue;
    if (!/^[\w!#$%&'*+.^\x60|~-]+$/.test(name) || /[\x00-\x08\x0a-\x1f\x7f]/.test(value))
      throw Error("Enter a header name and a single-line value.");
    if (["content-length", "transfer-encoding"].includes(name.toLowerCase()))
      throw Error("Remove transport headers such as Content-Length. Home Assistant sets them.");
    if (keys.has(name.toLowerCase())) throw Error("Header names must be unique.");
    keys.add(name.toLowerCase());
    headers.push([name, value]);
  }
  return Object.fromEntries(headers);
}

export function rawHeaders(raw) {
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    /* use the same error as non-object input */
  }
  if (!obj || Array.isArray(obj) || typeof obj !== "object")
    throw Error("Headers must be a valid JSON object.");
  const rows = Object.entries(obj).map(([name, value]) => {
    if (typeof value === "object" && value !== null) throw Error("Header values must be simple values.");
    return [name, String(value)];
  });
  checkedHeaders(rows);
  return rows;
}

export function request(form) {
  const url = form.url.trim();
  if (!form.source_name.trim() || !url) throw Error("Enter a source name and URL first.");
  if (!httpAddress(url)) throw Error("Enter a valid HTTP or HTTPS URL.");
  const result = {
    url,
    method: form.method,
    headers: checkedHeaders(form.headers),
    verify_ssl: form.verify_ssl,
  };
  if (form.method === "POST") {
    if (form.payload) result.payload = form.payload;
    if (form.body_format !== "auto") result.body_format = form.body_format;
    if (form.body_format === "json") {
      try {
        JSON.parse(form.payload);
      } catch {
        throw Error("The request body must be valid JSON.");
      }
    }
  }
  return result;
}
