import { html, nothing } from "lit";
import { ifDefined } from "lit/directives/if-defined.js";
import { repeat } from "lit/directives/repeat.js";
import {
  classes,
  statistics,
  suggest,
  suggestedFormat,
  numbersIn,
  needsFormat,
  numberExample,
} from "./metadata.js";
import { numericOp, operations, asEntity, setOperation } from "./draft.js";
import { dayLink, httpAddress, rawHeaders, parseCurl } from "./request.js";

export function input(label, value, onInput, opt = {}) {
  return html`<label class="field"
    >${label}
    <input
      type=${opt.type || "text"}
      .value=${String(value ?? "")}
      class=${opt.cls || ""}
      aria-label=${label}
      id=${ifDefined(opt.id)}
      data-path=${ifDefined(opt.path)}
      min=${ifDefined(opt.min)}
      max=${ifDefined(opt.max)}
      maxlength=${ifDefined(opt.limit)}
      ?readonly=${Boolean(opt.readonly)}
      autocomplete="off"
      spellcheck="false"
      placeholder=${opt.placeholder || ""}
      @input=${(e) => onInput(e.target.value)}
    />
  </label>`;
}

export function select(label, value, options, onChange, cls = "") {
  return html`<label class="field"
    >${label}<select aria-label=${label} class=${cls} @change=${(e) => onChange(e.target.value)}>
      ${Object.entries(options).map(([v, text]) => html`<option value=${v} .selected=${value === v}>${text}</option>`)}
    </select></label
  >`;
}

export function check(label, checked, change) {
  return html`<label class="check"
    ><input
      type="checkbox"
      .checked=${Boolean(checked)}
      @change=${(e) => change(e.target.checked)}
    />${label}</label
  >`;
}
export const error = (msg) =>
  msg ? html`<div role="alert" class="notice error">${msg}</div>` : nothing;
export const status = (msg) => (msg ? html`<div role="status" class="notice">${msg}</div>` : nothing);
const policies = {
  truncate: "Truncate and keep full text",
  attribute_only: "Store full text as an attribute",
  unavailable: "Mark unavailable",
};

export function connectionOptions(p, d) {
  const f = d.form,
    repair = d.mode === "repair";
  const set = (key, v) => {
    f[key] = v;
    p.requestChanged(d);
  };
  const guard = (fn) => {
    try {
      fn();
      d.requestError = "";
    } catch (e) {
      d.requestError = e.message;
    }
    p.requestUpdate();
  };

  return html`
    ${
      !repair
        ? html`<details>
            <summary>Paste cURL or use today’s date</summary>
            <div class="stack">
              <p>
                Use these shortcuts only if your provider requires a date in the address. Use
                <code>{today}</code> for YYYY-MM-DD or combine <code>{yyyy}</code>, <code>{mm}</code> and
                <code>{dd}</code>. Home Assistant uses its local date on each request.
              </p>
              <label class="field"
                >cURL command<textarea
                  aria-label="cURL command"
                  spellcheck="false"
                  .value=${d.curl || ""}
                  @input=${(e) => (d.curl = e.target.value)}
                ></textarea>
              </label>
              <p class="hint">
                A cURL command is a request you can copy from a provider’s instructions. Paste a single
                GET or POST request here. Import replaces the connection fields. Review the address,
                headers and body before testing.
              </p>
              <div>
                <button
                  @click=${() =>
                    guard(() => {
                      Object.assign(f, parseCurl(d.curl || ""));
                      d.curl = "";
                      d.raw = null;
                      p.requestChanged(d);
                    })}
                >
                  Fill from cURL
                </button>
              </div>
            </div>
          </details>`
        : nothing
    }
    <details class="request-settings">
      <summary>${d.guide ? "Access keys and request settings" : "Advanced request settings"}</summary>
      <div class="stack">
        <div class="grid">
          ${select("Request method", f.method, { GET: "GET", POST: "POST" }, (v) => set("method", v))}
          ${f.method === "POST" ? select("Body format", f.body_format, { auto: "Detect JSON or text", json: "JSON", form: "Form (URL-encoded)", text: "Plain text", custom: "Custom Content-Type" }, (v) => set("body_format", v)) : nothing}
        </div>
        ${
          f.method === "POST"
            ? html`<label class="field"
                  >Request body<textarea
                    spellcheck="false"
                    .value=${f.payload}
                    @input=${(e) => set("payload", e.target.value)}
                  ></textarea>
                </label>
                <small
                  >Explicit Content-Type headers take precedence. Form bodies use
                  name=value&amp;key=value.</small
                >`
            : nothing
        }
        <div class="head">
          <h3>Headers</h3>
          <button @click=${() => set("headers", [...f.headers, ["", ""]])}>Add header</button>
        </div>
        <p class="hint">
          If your service asks for an access key, use the header name and value it provides. Keep the key
          private.
        </p>
        ${repeat(
          f.headers,
          (row) => row,
          (row, i) =>
            html`<div class="header-row">
              ${input("Header name " + (i + 1), row[0], (v) => {
                row[0] = v;
                p.requestChanged(d);
              })}
              ${input(
                "Header value " + (i + 1),
                row[1],
                (v) => {
                  row[1] = v;
                  p.requestChanged(d);
                },
                { type: "password" },
              )}
              <button
                @click=${() =>
                  set(
                    "headers",
                    f.headers.filter((r) => r !== row),
                  )}
              >
                Remove
              </button>
            </div>`,
        )}
        <details>
          <summary
            @click=${(e) => {
              if (!e.currentTarget.parentElement.open) {
                d.raw = JSON.stringify(Object.fromEntries(f.headers), null, 2);
                p.requestUpdate();
              }
            }}
          >
            Raw headers JSON
          </summary>
          <div class="stack">
            <textarea
              aria-label="Raw headers JSON"
              spellcheck="false"
              .value=${d.raw ?? ""}
              @input=${(e) => (d.raw = e.target.value)}
            ></textarea>
            <div>
              <button @click=${() => guard(() => set("headers", rawHeaders(d.raw)))}>Apply JSON</button>
            </div>
          </div>
        </details>
        ${check("Verify SSL certificate", f.verify_ssl, (v) => set("verify_ssl", v))}
        ${!f.verify_ssl ? html`<small class="warning">Certificate verification is off. Only use this for trusted local services.</small>` : nothing}
      </div>
    </details>
  `;
}
export function requestWarnings(d) {
  const f = d.form;
  return html`
    ${f.method === "POST" ? html`<p class="notice warning">Preview, testing, saving and polling send real POST requests. Use a read-only API endpoint.</p>` : nothing}
    ${error(d.requestError)}
  `;
}

export function requestView(p, d) {
  const f = d.form,
    repair = d.mode === "repair";
  const set = (key, v) => {
    f[key] = v;
    p.requestChanged(d);
  };
  const http = httpAddress(f.url);
  const connection = html`<fieldset class="stack" ?disabled=${repair}>
    ${
      d.mode === "create"
        ? html`<div class="tabs">
            ${[
              ["json", "Data link (JSON / API)"],
              ["scrape", "Web page"],
            ].map(
              ([value, label]) =>
                html` <button
                  data-source=${value}
                  aria-pressed=${f.source_type === value}
                  class=${f.source_type === value ? "active" : ""}
                  @click=${() => {
                    if (f.source_type !== value) {
                      if (
                        (d.selectedRows.length || d.hasPendingEdits) &&
                        !confirm("Change how to read this link? Your selected readings will be cleared.")
                      )
                        return;
                      f.source_type = value;
                      d.resetResults();
                      p.requestUpdate();
                    }
                  }}
                >
                  ${label}
                </button>`,
            )}
          </div>`
        : nothing
    }
    <div class="grid">
      ${input(
        "Source name",
        f.source_name,
        (v) => {
          f.source_name = v;
          p.touch();
        },
        { limit: 100, placeholder: "Dublin weather" },
      )}
      ${input("Website address", f.url, (v) => set("url", v), { type: "url", placeholder: "https://example.org/weather" })}
    </div>
    ${connectionOptions(p, d)}
  </fieldset>`;
  return html`<section class="card stack">
    ${
      repair
        ? html`<h2>1. Fix ${d.issue.name}</h2>
            <p>
              Find the replacement reading on ${f.source_name}. Your sensor name, history and other
              readings will stay in place.
            </p>
            <details>
              <summary>View saved connection</summary>
              ${connection}
            </details>`
        : html`<h2>1. Source</h2>
            ${connection}`
    }
    ${requestWarnings(d)}
    ${
      f.source_type === "json"
        ? html`<div class="actions">
            <button class="primary" ?disabled=${d.loading} @click=${() => p.loadJSON(d)}>
              ${d.loading ? "Loading…" : "Show readings"}
            </button>
            ${d.mode === "edit" ? html`<small>Load a fresh sample without replacing saved selections.</small>` : nothing}
          </div>`
        : html`<div class="actions">
            <a
              class="link"
              href=${http ? dayLink(f.url, p.hass) : nothing}
              rel="noopener noreferrer"
              target="_blank"
              >Open page ↗</a
            >
            <small>Open the real site in another tab to copy the value you want.</small>
          </div>`
    }
  </section>`;
}

export function behaviour(p, d) {
  const f = d.form;
  const set = (k, v) => {
    f[k] = v;
    p.touch();
  };
  return html`<section class="card stack">
    <h2>Updates and connection problems</h2>
    <div class="grid">
      ${input("Update interval (minutes)", f.scan_interval, (v) => set("scan_interval", v), { type: "number", min: 1, max: 1440 })}
      ${select("When an update fails", f.failure_mode, { unavailable: "Mark unavailable", keep_last: "Keep the last value if the website is offline", keep_last_reading: "Keep the last value if the website or reading fails" }, (v) => set("failure_mode", v))}
      ${f.failure_mode !== "unavailable" ? input("Maximum age of retained value (minutes)", f.max_stale_minutes, (v) => set("max_stale_minutes", v), { type: "number", min: 1, max: 525600, placeholder: "No limit" }) : nothing}
      ${d.guide ? nothing : select("Default handling if a state exceeds 255 characters", f.long_text_policy, policies, (v) => set("long_text_policy", v))}
    </div>
  </section>`;
}

function suggestions(items, hint) {
  return {
    auto: hint && items[hint] ? "Suggested: " + items[hint] : "Automatic (no suggestion)",
    none: "None",
    ...items,
  };
}

export function settings(p, row, kind = "json") {
  const state = kind === "state",
    page = kind === "page",
    draft = kind === "draft",
    guide = kind === "guide";
  const type = row.value_type;
  const set = (k, v) => {
    row[k] = v;
    if (k === "unit") row.pence = false;
    row.configured = true;
    if (k === "unit" && v.trim() && row.value_type === "text") {
      row.value_type = "number";
      row.device_class = row.state_class = "auto";
    }
    if (k === "value_type") {
      if (v !== "number") {
        row.unit = "";
        row.pence = false;
      }
      row.device_class = row.state_class = "auto";
    }
    p.touch();
  };
  const hint = suggest(row);
  const format = row.number_format || suggestedFormat(row);
  const occurrences = numbersIn(row.sample?.preview);
  const types = {
    text: "Text",
    number: "Number",
    boolean: "True / false text",
    binary: "On/off (binary sensor)",
    date: "Date",
    timestamp: "Date and time",
  };
  const devices = Object.fromEntries(classes);
  const binary = {
    none: "Generic on/off",
    door: "Door",
    window: "Window",
    opening: "Opening",
    moisture: "Moisture",
    motion: "Motion",
    occupancy: "Occupancy",
    connectivity: "Connectivity",
    problem: "Problem",
    power: "Power",
    running: "Running",
    battery: "Low battery",
  };
  const options = html`
    ${type === "json" ? nothing : select("Value type", type, numericOp(row.operation) ? { number: "Number" } : types, (v) => set("value_type", v))}
    ${
      type === "number"
        ? html`
            ${
              row.operation === "count"
                ? nothing
                : html`
                    ${select("Number format", format, { auto: "Automatic", decimal_dot: "Decimal point · 1,234.56", decimal_comma: "Decimal comma · 1.234,56" }, (v) => set("number_format", v))}
                    ${select(
                      "Read number from",
                      row.number_index == null ? "whole" : String(row.number_index),
                      {
                        whole: "Entire value",
                        ...Object.fromEntries(
                          Array.from(
                            {
                              length: Math.min(
                                100,
                                Math.max(1, occurrences.length, (row.number_index ?? 0) + 1),
                              ),
                            },
                            (_, i) => [
                              String(i),
                              "Number " + (i + 1) + (occurrences[i] ? " · " + occurrences[i] : " in text"),
                            ],
                          ),
                        ),
                      },
                      (v) => {
                        row.number_index = v === "whole" ? null : Number(v);
                        set("number_format", suggestedFormat(row));
                      },
                    )}
                    ${select("Decimal places", row.decimals == null ? "" : String(row.decimals), { "": "Keep original precision", ...Object.fromEntries(Array.from({ length: 13 }, (_, i) => [i, String(i)])) }, (v) => set("decimals", v))}
                    ${
                      row.pence || ["p", "p/kWh"].includes(row.unit)
                        ? check("Convert pence to pounds", row.pence, (v) => {
                            row.unit = (v ? "GBP" : "p") + (row.unit.endsWith("/kWh") ? "/kWh" : "");
                            set("pence", v);
                          })
                        : nothing
                    }
                  `
            }
            ${select("What does this reading represent?", row.device_class || "auto", suggestions(devices, hint.deviceClass), (v) => set("device_class", v))}
            ${select("History and statistics", row.state_class || "auto", suggestions(statistics, hint.stateClass), (v) => set("state_class", v))}
          `
        : nothing
    }
    ${type === "binary" ? select("Binary sensor type", row.device_class === "auto" ? "none" : row.device_class || "none", binary, (v) => set("device_class", v)) : nothing}
    ${
      type === "binary" || type === "boolean"
        ? html`<div class="stack">
            ${select("Match words by", row.word_match || "exact", { exact: "Exactly matches", prefix: "Starts with a whole word", literal_prefix: "Starts with any text", contains: "Contains whole words" }, (v) => set("word_match", v))}
            ${check("Use only my words", row.custom_words_only, (v) => set("custom_words_only", v))}
            <small>${row.custom_words_only
              ? "Enter at least one phrase for each state, one per line. Standard words are ignored."
              : "Open, yes and on already work, as do closed, no and off. Add other labels exactly as they appear, one per line. Capitalisation doesn’t matter."}</small>
            ${["on", "off"].map((side) => {
              const key = side + "_words";
              const label = "Other words for " + side;
              return html`<label class="field"
                >${label}<textarea
                  rows="2"
                  .value=${(row[key] || []).join("\n")}
                  aria-label=${label}
                  placeholder=${side === "on" ? "Open now" : "Back later"}
                  @input=${(e) => set(key, e.target.value.split("\n"))}
                ></textarea>
              </label>`;
            })}
          </div>`
        : nothing
    }
    ${type === "date" ? select("Date order", row.date_format || "iso", { iso: "Year first · 2026-12-29", day_first: "Day first · 29/12/2026", month_first: "Month first · 12/29/2026" }, (v) => set("date_format", v)) : nothing}
    ${type === "timestamp" ? select("Time format", row.time_format || "auto", { auto: "Automatic", unix: "Unix seconds", unix_ms: "Unix milliseconds" }, (v) => set("time_format", v)) : nothing}
    ${type === "timestamp" ? select("Repeated hour when clocks change", row.repeated_hour || "first", { first: "First occurrence", second: "Second occurrence", reject: "Require an offset" }, (v) => set("repeated_hour", v)) : nothing}
    ${type === "text" ? select("Long text handling", row.long_text_policy || "", { "": "Source default", ...policies }, (v) => set("long_text_policy", v)) : nothing}
  `;
  return html`<div class="grid">
      ${
        state
          ? nothing
          : input(draft ? "New sensor name" : "Sensor name", row.name, (v) => set("name", v), {
              cls: page ? "scrape-added-name" : "json-name",
              path: row.path,
              limit: 150,
            })
      }
      ${
        type === "number" || (type === "text" && !guide)
          ? input(
              state ? "State unit (optional)" : draft ? "New sensor unit (optional)" : "Unit (optional)",
              row.unit,
              (v) => set("unit", v),
              {
                cls: page ? "scrape-added-unit" : "json-unit",
                path: row.path,
                limit: 100,
                placeholder: "e.g. °C",
              },
            )
          : nothing
      }
      ${
        guide
          ? html`<details class="reading-options">
              <summary>Reading options</summary>
              <div class="grid">${options}</div>
            </details>`
          : options
      }
    </div>
    ${
      ["number", "text"].includes(type) &&
      hint.deviceClass &&
      !row.unit &&
      (!row.device_class || row.device_class === "auto")
        ? html`<p class="hint">
            Enter a unit${hint.deviceClass === "temperature" ? " (°C, °F or K)" : ""} to use the
            suggested ${devices[hint.deviceClass] || hint.deviceClass} type. Without one, no device type
            is assigned.
          </p>`
        : nothing
    }
    ${p.draft.legacyTemperature(row) ? html`<p class="hint">This older reading has no temperature unit. Enter °C, °F or K to enable temperature conversion. You can still save changes to the rest of the source.</p>` : nothing}
    ${type === "number" && !row.unit && !hint.deviceClass && hint.stateClass === "measurement" ? html`<p class="hint">Add the currency or rate shown by the service, for example GBP or EUR/kWh.</p>` : nothing}
    ${
      type === "number" &&
      row.operation !== "count" &&
      row.sample &&
      !row.sample.stored &&
      !["int", "float", "NoneType"].includes(row.sample.value_type)
        ? html`<small class="number-hint"
            >${format === "auto" ? "Check the website’s format before saving." : format === "decimal_dot" ? "Using a decimal point, as in 1,234.56." : "Using a decimal comma, as in 1.234,56."}
            ${guide && format !== "auto" ? "Change this in Reading options." : ""}</small
          >`
        : nothing
    }
    ${
      needsFormat(row)
        ? html`<div class="stack">
            ${select("How does the website display larger numbers?", "", { "": "Choose the closest example", decimal_dot: "1,234.56 or 1 234.56", decimal_comma: "1.234,56 or 1 234,56" }, (v) => set("number_format", v))}
            <small>Your display format looks like ${numberExample(p.hass.locale)}.</small>
          </div>`
        : nothing
    }
    ${type === "text" && occurrences.length > 0 ? html`<small>To use a number in this text, choose Number and select it under Read number from.</small>` : nothing}
    ${type === "timestamp" ? html`<small>Automatic recognises RSS and ISO dates with times and 10 or 13 digit Unix timestamps. A time without an offset uses the Home Assistant time zone.</small>` : nothing}
    ${type === "date" ? html`<small>Written dates like 29 December 2026 work with Year first. For dates like 03/04/2026, choose the order used on the website.</small>` : nothing}
    ${
      row.sample?.preview !== undefined &&
      !row.sample.stored &&
      !p.draft?.outdated &&
      !p.draft?.guide?.example &&
      type !== "text" &&
      type !== "json" &&
      (!row.operation || guide)
        ? html`<wda-value-preview
            .sample=${{ hass: p.hass, raw: row.sample, entity: asEntity({ ...row, key: row.key || "sample", name: row.name || "Sample" }) }}
          ></wda-value-preview>`
        : nothing
    }`;
}

export function listFields(p, row, embedded = false) {
  const set = (k, v) => {
    if (k === "operation") setOperation(row, v);
    else row[k] = v;
    p.touch();
  };
  return html`<div class="grid">
    ${input("Array path", embedded ? row.embedded_path : row.path, (v) => set(embedded ? "embedded_path" : "path", v), { placeholder: "Leave empty for root array" })}
    ${select("List operation", row.operation, operations, (v) => set("operation", v))}
    ${check("Filter by content", row.filter_path != null, (v) => {
      row.filter_value = "";
      set("filter_path", v ? "/name" : null);
    })}
    ${row.operation !== "count" ? input("Return field", row.item_path, (v) => set("item_path", v), { placeholder: "/temperature or empty for the item" }) : nothing}
    ${
      row.filter_path != null
        ? html`
            ${input("Where field", row.filter_path, (v) => set("filter_path", v), { placeholder: "/name" })}
            ${input("Equals", row.filter_value, (v) => set("filter_value", v), { placeholder: "Dublin" })}
          `
        : nothing
    }
  </div>`;
}
