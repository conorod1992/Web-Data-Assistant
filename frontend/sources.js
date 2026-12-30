import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { advice, nextCheck, timeLabel } from "./guidance.js";
import { error, status } from "./controls.js";

function health(p, s) {
  const values = (s.sensors || []).map((sensor) => p.hass.states?.[sensor.entity_id]).filter(Boolean);
  const last =
    s.last_successful_update ||
    values.find((v) => v.attributes?.last_successful_update)?.attributes.last_successful_update;
  const lastTime = Date.parse(last);
  const expires = s.max_stale_minutes && lastTime ? lastTime + s.max_stale_minutes * 60000 : null;
  const expired = expires && expires <= Date.now();
  const valid = values.some((v) => !["unknown", "unavailable"].includes(v.state));
  const retained =
    ["keep_last", "keep_last_reading"].includes(s.failure_mode) &&
    !expired &&
    (values.length ? valid : Boolean(last));
  let tone = "available",
    label = "Working";
  if (s.state !== "loaded") {
    tone = "unavailable";
    label = "Not loaded";
  } else if (!s.source_available) {
    tone = retained ? "retained" : "unavailable";
    label = retained ? "Offline · Last reading kept" : "Website unavailable";
  } else if (s.extraction_error_count) {
    tone = "degraded";
    label =
      "Needs attention · " +
      s.extraction_error_count +
      (s.extraction_error_count === 1 ? " reading" : " readings");
  } else if (s.sensors?.length > values.length || values.some((v) => v.state === "unavailable")) {
    tone = "degraded";
    label = "Check readings";
  }
  return { last, expired, retained, expires, tone, label };
}

function moreInfo(p, entityId) {
  p.dispatchEvent(
    new CustomEvent("hass-more-info", { detail: { entityId }, bubbles: true, composed: true }),
  );
}

function reading(p, sensor) {
  const value = p.hass.states?.[sensor.entity_id];
  const unit = value?.attributes?.unit_of_measurement;
  const kept = value?.attributes?.last_successful_update;
  const formatted = value
    ? p.hass.formatEntityState?.(value) ||
      value.state + (unit && !["unknown", "unavailable"].includes(value.state) ? " " + unit : "")
    : "Unavailable";
  return html`<button
    class="reading"
    title=${sensor.entity_id || sensor.name}
    ?disabled=${!sensor.entity_id}
    @click=${() => moreInfo(p, sensor.entity_id)}
  >
    <span>${sensor.name} ↗</span><strong>${formatted}</strong>
    ${kept ? html`<small title=${kept}>Last good reading · ${timeLabel(kept)}</small>` : nothing}
    ${value?.state === "unknown" ? html`<small>The service sent no value</small>` : nothing}
  </button>`;
}

function sourceCard(p, s) {
  const h = health(p, s),
    id = s.entry_id,
    busy = p.busy != null;
  const refresh = p.busy === id;
  const open = p.menu === id;
  const next = nextCheck(s);
  return html`<article
    class="card source-card stack"
    @keydown=${(e) => {
      if (open && e.key === "Escape") {
        e.currentTarget.querySelector(".more").focus();
        p.menu = null;
        p.requestUpdate();
      }
    }}
  >
    <div class="head">
      <div>
        <h3>${s.title}</h3>
        <div class="muted">${s.url}</div>
      </div>
      ${
        s.status_entity_id
          ? html`<button
              class=${"health " + h.tone}
              title="Open source status"
              @click=${() => moreInfo(p, s.status_entity_id)}
            >
              ${h.label}
            </button>`
          : html`<span class=${"health " + h.tone}>${h.label}</span>`
      }
    </div>
    ${s.sensors?.length ? html`<div class="readings">${s.sensors.map((sensor) => reading(p, sensor))}</div>` : nothing}
    <div class="meta">
      <span>${s.source_type === "json" ? "Data link" : "Website"}</span
      ><span>${s.entity_count} sensor${s.entity_count === 1 ? "" : "s"}</span>
      <span>Every ${s.scan_interval} min</span
      ><span title=${h.last ? new Date(h.last).toLocaleString() : ""}
        >Last update · ${timeLabel(h.last)}</span
      >
      ${next ? html`<span>${next}</span>` : nothing}
    </div>
    ${
      !s.source_available
        ? html`<div class="notice warning">
            <strong
              >${s.state === "loaded" ? "The source could not be reached" : "Home Assistant has not loaded this source"}</strong
            >
            <p>
              ${
                h.retained
                  ? "Last known values are being retained." +
                    (h.expires
                      ? s.failure_mode === "keep_last_reading"
                        ? " Each reading expires " +
                          s.max_stale_minutes +
                          " min after its last good update."
                        : " They remain valid until " + new Date(h.expires).toLocaleString() + "."
                      : "")
                  : (h.expired ? "The retained-value age limit has been reached. " : "") +
                    "The sensors are unavailable until the source recovers."
              }
            </p>
            ${
              s.source_error
                ? html`<p>${advice(s.source_error)}</p>
                    <details>
                      <summary>Technical details</summary>
                      <p>${s.source_error}</p>
                    </details>`
                : nothing
            }
          </div>`
        : nothing
    }
    ${
      s.extraction_issues?.length
        ? html`<div class="notice warning stack">
            <p>The source loaded successfully, but these readings need attention.</p>
            ${s.extraction_issues.map(
              (issue) =>
                html`<div class="head">
                  <div>
                    <strong>${issue.name}</strong>
                    <p>${advice(issue.error, issue.code)}</p>
                    <details>
                      <summary>Technical details</summary>
                      <p>${issue.error}</p>
                      <code>${issue.target}</code>
                    </details>
                  </div>
                  <button
                    ?disabled=${busy}
                    @click=${() => p.open(s, issue.repairable ? "repair" : "edit", issue.repairable ? issue : null)}
                  >
                    ${issue.repairable ? "Fix reading" : "Use Edit"}
                  </button>
                </div>`,
            )}
          </div>`
        : nothing
    }
    <div class="actions">
      <button
        ?disabled=${busy || s.state !== "loaded"}
        @click=${() => p.refresh(s)}
      >
        ${refresh ? "Refreshing…" : Date.parse(s.retry_at) > Date.now() ? "Try again now" : s.source_available ? "Refresh now" : "Try now"}
      </button>
      <button ?disabled=${busy} @click=${() => p.open(s, "edit")}>Edit</button>
      <button ?disabled=${busy} @click=${() => p.open(s, "append")}>Add reading</button>
      <button
        class="more"
        aria-label="More actions"
        .title=${"More actions for " + s.title}
        aria-expanded=${String(open)}
        @click=${() => {
          p.menu = open ? null : id;
          p.requestUpdate();
        }}
      >
        •••
      </button>
    </div>
    ${
      open
        ? html`<div class="more-actions">
            <button class="quiet" ?disabled=${busy} @click=${() => p.open(s, "duplicate")}>
              Duplicate
            </button>
            <button class="quiet" ?disabled=${busy} @click=${() => p.exportSource(s)}>Export</button>
            <div class="spacer"></div>
            <button
              class="quiet danger"
              ?disabled=${busy}
              @click=${() => {
                p.menu = null;
                p.deleting = id;
                p.requestUpdate();
              }}
            >
              Delete
            </button>
          </div>`
        : nothing
    }
    ${
      p.deleting === id
        ? html`<div class="notice warning stack">
            <strong>Delete ${s.title}?</strong>
            <p>This removes the source and its Home Assistant sensor entities.</p>
            <div class="actions">
              <button
                ?disabled=${busy}
                @click=${() => {
                  p.deleting = null;
                  p.requestUpdate();
                }}
              >
                Cancel
              </button>
              <button class="danger" ?disabled=${busy} @click=${() => p.removeSource(s)}>
                Delete source
              </button>
            </div>
          </div>`
        : nothing
    }
  </article>`;
}

function completed(p) {
  const source = p.items.find((s) => s.entry_id === p.created);
  if (!source) return nothing;
  return html`<section class="completion card stack">
    <h2 tabindex="-1">Setup complete</h2>
    <p>
      Open a sensor to see it in Home Assistant. You can also use it on a dashboard or in an automation.
    </p>
    <div class="actions">
      ${source.sensors.filter((s) => s.entity_id).map((s) => html`<button @click=${() => moreInfo(p, s.entity_id)}>View sensor · ${s.name}</button>`)}
      <button ?disabled=${!!p.busy} @click=${() => p.open(source, "append")}>Add another reading</button>
      <button
        class="primary"
        @click=${() => {
          p.created = null;
          p.message = "";
          p.requestUpdate();
        }}
      >
        Done
      </button>
    </div>
  </section>`;
}

export function sources(p) {
  return html`<div class="head">
      <h2>Web sensors</h2>
      <div class="actions">
        <button ?disabled=${!!p.busy} @click=${() => p.begin(-1)}>Try an example</button>
        <button ?disabled=${!!p.busy} @click=${() => p.share("import")}>Import</button>
        <button class="primary" ?disabled=${!!p.busy} @click=${() => p.begin()}>Add a web sensor</button>
      </div>
    </div>
    ${error(p.listError)}${error(p.actionError)}${status(p.message)}
    ${p.created ? completed(p) : nothing}
    ${
      p.sharing
        ? html`<section class="card stack">
            <h3>${p.sharing === "import" ? "Import a setup" : "Share this setup"}</h3>
            ${
              p.sharing === "import"
                ? html`<p>
                    Choose a Web Data Assistant file. You’ll review the readings and enter your own
                    website address before anything is saved.
                  </p>`
                : html`<p>
                    The file contains names and extraction rules. The address, headers, body, credentials
                    and TLS settings are left out. Check names, selectors and filter values for private
                    information before sharing.
                  </p>`
            }
            ${p.sharing === "import" ? html`<input aria-label="Recipe file" type="file" accept=".json,application/json" @change=${(e) => p.readFile(e.target.files[0])} />` : nothing}
            <details ?open=${p.sharing === "export"}>
              <summary>
                ${p.sharing === "import" ? "Paste or inspect setup text" : "Review setup text"}
              </summary>
              <label class="field"
                >Source recipe<textarea
                  rows="9"
                  spellcheck="false"
                  aria-label="Source recipe"
                  .value=${p.recipe}
                  ?readonly=${p.sharing !== "import"}
                  @input=${(e) => {
                    p.recipeRevision++;
                    p.recipe = e.target.value;
                    p.shareError = "";
                    p.requestUpdate();
                  }}
                ></textarea>
              </label>
            </details>
            ${error(p.shareError)}
            <div class="actions">
              ${
                p.sharing === "import"
                  ? html`<button
                      class="primary"
                      ?disabled=${!!p.busy || !p.recipe.trim()}
                      @click=${() => p.importSource()}
                    >
                      Review import
                    </button>`
                  : html`<button class="primary" @click=${() => p.download()}>Download JSON</button>`
              }
              <button @click=${() => p.share(null)}>Cancel</button>
            </div>
          </section>`
        : nothing
    }
    ${p.loadingList && !p.items.length ? html`<p>Loading sources…</p>` : nothing}
    ${p.items.length ? html`<p class="muted dashboard-note">Sensors from the same source share one check for updates. Select a reading to open its history.</p>` : nothing}
    ${repeat(
      p.items,
      (s) => s.entry_id,
      (s) => sourceCard(p, s),
    )}
    ${
      !p.items.length && !p.loadingList && !p.listError
        ? html`<section class="card stack empty">
            <div class="empty-icon"><ha-icon icon="mdi:web-box"></ha-icon></div>
            <h3>Turn a website reading into a sensor</h3>
            <p class="muted">
              Track the temperature, a price or whether a shop is open. Choose Add a web sensor or
              practise with an example first.
            </p>
          </section>`
        : nothing
    } `;
}
