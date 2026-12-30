import { LitElement, css, html, nothing } from "lit";
import { styles } from "./styles.js";
import { displayValue } from "./guidance.js";

// Use the server's own parser so the displayed conversion always matches polling.
// This command only sends the displayed sample to HA, never the request/credentials.
class ValuePreview extends LitElement {
  static styles = [
    styles,
    css`
      :host {
        height: auto;
        overflow: visible;
        background: transparent;
      }
    `,
  ];
  set sample({ hass, raw, entity }) {
    let value = raw.value_type === "NoneType" ? null : raw.preview;
    if (["int", "float"].includes(raw.value_type) && Number.isFinite(Number(value)))
      value = Number(value);
    const signature = JSON.stringify({ value, entity });
    if (this.last === signature) return;
    this.last = signature;
    this.message = "";
    this.requestUpdate();
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      try {
        const result = await hass.callWS({ type: "web_data_assistant/preview_value", entity, value });
        if (this.last !== signature) return;
        this.invalid = false;
        this.message =
          "Converted value: " +
          displayValue(entity.value_type, result.preview) +
          (entity.unit && value !== null ? " " + entity.unit : "");
      } catch (e) {
        if (this.last !== signature) return;
        this.invalid = true;
        this.message = e.message || "Test the reading to check its format.";
      }
      this.requestUpdate();
    }, 180);
  }

  disconnectedCallback() {
    clearTimeout(this.timer);
    this.last = null;
    super.disconnectedCallback();
  }
  render() {
    return html`<div aria-live="polite" class=${this.invalid ? "value-error" : "value-preview"}>
      ${this.message}
    </div>`;
  }
}
customElements.define("wda-value-preview", ValuePreview);

export function preview(d) {
  const entities = d.entities();
  if (!entities.length) return nothing;
  const samples = new Map(d.fields.map((row) => [row.path, row.sample?.preview]));
  return html`<section class="ha-create-preview card stack">
    <h2>What Home Assistant will create</h2>
    ${entities.map((item) => {
      const attrs = Object.entries(item.attributes || {});
      const page = d.pageRows.find((row) => row.key === item.key);
      const raw = page?.sample?.preview ?? samples.get(item.path);
      const sample =
        d.sample?.values[item.key] ??
        (item.operation
          ? "Use Test readings"
          : item.value_type === "json" || (item.path === undefined && !item.selector)
            ? "Loaded"
            : raw);
      const issue = d.sample && Object.hasOwn(d.sample.errors, item.key) && d.sample.errors[item.key];
      const unit =
        item.unit &&
        sample !== "Unknown" &&
        !String(sample ?? "")
          .trim()
          .endsWith(item.unit)
          ? item.unit
          : "";
      return html`<article class="ha-preview-entity stack">
        <div class="head">
          <strong>${item.name || "Unnamed"}</strong>
          <span class="tag"
            >${item.value_type === "binary" ? "binary_sensor" : "sensor"} · ${item.value_type}</span
          >
        </div>
        ${
          issue
            ? html`<p class="notice error">${issue}</p>`
            : html`<div>${sample ?? "Awaiting sample"} ${unit}</div>`
        }
        <div class="meta">
          ${d.outdated && !d.sample ? html`<span>Previous sample</span>` : nothing}
          <span>Stable entity key: ${item.key}</span>
          ${item.device_class ? html`<span>Home Assistant type: ${item.device_class}</span>` : nothing}
          ${item.state_class ? html`<span>Statistics: ${item.state_class}</span>` : nothing}
          ${item.value_type === "text" ? html`<span>Long text: ${item.long_text_policy || d.form.long_text_policy}</span>` : nothing}
        </div>
        ${
          attrs.length
            ? html`<div>
                <strong>${attrs.length} attribute${attrs.length === 1 ? "" : "s"}</strong>
                ${attrs.map(([name, path]) => html`<p>${name} · <code>${samples.get(path) ?? path}</code></p>`)}
                <small
                  >The 255-character state limit does not apply to attributes. Home Assistant metadata
                  names are prefixed with web_.</small
                >
              </div>`
            : nothing
        }
      </article>`;
    })}
  </section>`;
}
