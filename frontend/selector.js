import { LitElement, css, html, nothing } from "lit";
import { styles } from "./styles.js";

/** A picker belongs to one source and selection. All source content is rendered as text. */
class WdaSelectorOptions extends LitElement {
  static styles = [
    styles,
    css`
      :host {
        height: auto;
        overflow: visible;
        background: transparent;
        font: inherit;
      }
      .summary,
      .option {
        border: 1px solid var(--line);
        border-radius: 8px;
        padding: 12px;
      }
      details {
        margin-top: 10px;
      }
      .custom {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 150px;
        gap: 10px;
      }
      .option {
        display: flex;
        gap: 10px;
        align-items: start;
        cursor: pointer;
        font-size: 14px;
      }
      .option input {
        margin-top: 3px;
      }
      .option:has(:checked) {
        background: var(--tint);
      }
      .option code {
        display: block;
        margin: 4px 0;
      }
      @media (max-width: 550px) {
        .custom {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  static createState(match) {
    return {
      open: false,
      selector: match?.selector || "",
      index: String(match?.index ?? 0),
      epoch: 0,
      busy: false,
      tested: null,
      error: "",
    };
  }

  set settings(data) {
    this.configure(data);
  }

  configure({ match, state, request, hass, attribute = null, disabled = false, repair = false }) {
    if (this.state !== state) {
      if (this.state) this.state.epoch++;
      // Keep the tested attribute with its selector when HA suspends this panel.
      state.attribute ??= attribute || match?.attribute || "";
    }
    this.match = match;
    this.state = state;
    this.request = request;
    this.hass = hass;
    this.lockAttribute = repair || Boolean(attribute);
    this.disabled = disabled;
    this.requestUpdate();
  }

  disconnectedCallback() {
    if (this.state) this.invalidate();
    super.disconnectedCallback();
  }

  get candidates() {
    return (Array.isArray(this.match?.candidates) ? this.match.candidates : []).slice(0, 5);
  }

  describe(candidate) {
    if (!candidate) return "Not assessed — test a custom selector below.";
    const count = candidate.match_count;
    const label =
      { strong: "Strong", moderate: "Moderate", fragile: "Fragile" }[candidate.stability] ||
      "Custom / not assessed";
    const matches =
      Number.isInteger(count) && count > 0
        ? count === 1
          ? "Unique match"
          : `Match ${Number(candidate.index) + 1} of ${count} (index ${candidate.index})`
        : `Index ${candidate.index || 0} · match count unavailable`;
    return `${label} · ${matches}`;
  }

  currentCandidate() {
    return (
      this.candidates.find(
        (item) => item.selector === this.match?.selector && item.index === this.match?.index,
      ) ||
      (this.match
        ? { ...this.match, stability: this.match.match_count > 1 ? "fragile" : undefined }
        : null)
    );
  }

  invalidate() {
    this.state.epoch++;
    this.state.tested = null;
    this.state.busy = false;
    this.state.error = "";
    this.requestUpdate();
  }

  emitSelection(match) {
    this.dispatchEvent(
      new CustomEvent("selector-chosen", { detail: match, bubbles: true, composed: true }),
    );
  }

  async testSelector() {
    const state = this.state;
    if (this.disabled || state.busy) return;
    this.invalidate();
    const epoch = state.epoch;
    // The epoch alone is insufficient if a different picker starts its own test.
    const active = () => this.isConnected && this.state === state && state.epoch === epoch;
    try {
      const selector = state.selector.trim();
      const indexText = state.index.trim();
      if (!selector || selector.length > 2000)
        throw Error("Enter a CSS selector (up to 2,000 characters).");
      if (!/^\d+$/.test(indexText) || !Number.isSafeInteger(Number(indexText)))
        throw Error("Match index must be a whole number starting at 0.");
      const request = this.request();
      if (!request.url) throw Error("Enter a page URL first.");
      const signature = JSON.stringify(request);
      state.busy = true;
      const message = {
        type: "web_data_assistant/test_html_selector",
        ...request,
        selector,
        index: Number(indexText),
      };
      if (state.attribute) message.attribute = state.attribute;
      const result = await this.hass.callWS(message);
      if (!active()) return;
      if (signature !== JSON.stringify(this.request()))
        throw Error("The request settings changed. Test the selector again.");
      state.tested = { ...result, signature, attribute: state.attribute };
    } catch (error) {
      if (active()) state.error = error.message || "The selector could not be tested.";
    } finally {
      if (active()) {
        state.busy = false;
        this.requestUpdate();
      }
    }
  }

  useTestedSelector() {
    const { tested, selector, index, busy } = this.state;
    if (this.disabled || busy || !tested) return;
    try {
      const { signature, ...result } = tested;
      if (
        signature !== JSON.stringify(this.request()) ||
        result.selector !== selector.trim() ||
        result.index !== Number(index.trim())
      ) {
        throw Error("The selector or request settings changed. Test again before using it.");
      }
      this.emitSelection({ ...result, candidates: [] });
    } catch (error) {
      this.invalidate();
      this.state.error = error.message;
    }
  }

  render() {
    const state = this.state;
    if (!state) return nothing;
    const current = this.currentCandidate();
    const tested = state.tested;
    const change = (key, value) => {
      state[key] = key === "attribute" ? value.trim() : value;
      this.invalidate();
    };
    return html` ${
        current
          ? html`<div class="summary stack">
              <strong>Match reliability · ${this.describe(current)}</strong>
              <p class="hint">${current.reason || "This selector has no stability rating."}</p>
              <code>${current.selector}</code>
            </div>`
          : nothing
      }
      <details .open=${Boolean(state.open)} @toggle=${(e) => (state.open = e.target.open)}>
        <summary>Change how this value is found</summary>
        <div class="stack">
          <p class="hint">
            Ratings describe this response. The page can change. Web Data Assistant uses the current text
            only to locate the element during setup.
          </p>
          ${
            this.candidates.length
              ? html`<div class="stack" role="group" aria-label="Suggested selectors">
                  ${this.candidates.map(
                    (candidate, i) =>
                      html` <label class="option">
                        <input
                          type="radio"
                          name="candidate"
                          value=${i}
                          .checked=${candidate.selector === this.match.selector && candidate.index === this.match.index}
                          ?disabled=${this.disabled}
                          @change=${(e) => {
                            if (e.target.checked) this.emitSelection({ ...this.match, ...candidate });
                          }}
                        />
                        <span
                          ><strong>${i === 0 ? "Recommended · " : ""}${this.describe(candidate)}</strong>
                          <code>${candidate.selector}</code>${candidate.reason}</span
                        >
                      </label>`,
                  )}
                </div>`
              : nothing
          }
          ${this.match ? html`<p>Selected sample: ${this.match.text || "(Empty text)"}</p>` : nothing}
          <div class="custom">
            <label class="field"
              >Custom CSS selector<input
                id="custom-selector"
                type="text"
                maxlength="2000"
                .value=${state.selector}
                spellcheck="false"
                ?disabled=${this.disabled}
                @input=${(e) => change("selector", e.target.value)}
            /></label>
            <label class="field"
              >Match index (starts at 0)<input
                id="custom-index"
                type="number"
                min="0"
                step="1"
                .value=${state.index}
                ?disabled=${this.disabled}
                @input=${(e) => change("index", e.target.value)}
            /></label>
            <label class="field"
              >HTML attribute (optional)<input
                id="custom-attribute"
                type="text"
                maxlength="200"
                placeholder="href, content, data-price…"
                .value=${state.attribute}
                ?disabled=${this.disabled || this.lockAttribute}
                @input=${(e) => change("attribute", e.target.value)}
            /></label>
          </div>
          <div class="actions">
            <button
              id="test-selector"
              ?disabled=${this.disabled || state.busy}
              @click=${this.testSelector}
            >
              ${state.busy ? "Testing…" : "Test selector"}
            </button>
            <button
              id="use-selector"
              ?disabled=${this.disabled || state.busy || !tested}
              @click=${this.useTestedSelector}
            >
              Use tested selector
            </button>
          </div>
          <div id="test-result" class="hint" aria-live="polite">
            ${
              state.error
                ? html`<p class="notice error" role="alert">${state.error}</p>`
                : tested
                  ? html`<p><strong>${this.describe(tested)}</strong></p>
                      <p>${tested.text || "(Empty text)"}</p>
                      <p>${tested.context}</p>
                      <p>Confirm this is the intended value before using it.</p>`
                  : "Test and apply custom changes before adding the sensor."
            }
          </div>
        </div>
      </details>`;
  }
}
customElements.define("wda-selector-options", WdaSelectorOptions);
