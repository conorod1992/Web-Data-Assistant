import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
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
  const retained = s.failure_mode === "keep_last" && !expired && (values.length ? valid : Boolean(last));
  let tone = "available",
    label = "Available";
  if (s.state !== "loaded") {
    tone = "unavailable";
    label = "Not loaded";
  } else if (!s.source_available) {
    tone = retained ? "retained" : "unavailable";
    label = retained ? "Source unavailable · retained" : "Source unavailable";
  } else if (s.extraction_error_count) {
    tone = "degraded";
    label = s.extraction_error_count + " extraction issue" + (s.extraction_error_count === 1 ? "" : "s");
  } else if (
    s.sensors?.length > values.length ||
    values.some((v) => ["unknown", "unavailable"].includes(v.state))
  ) {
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
  </button>`;
}

function sourceCard(p, s) {
  const h = health(p, s),
    id = s.entry_id,
    busy = p.busy != null;
  const refresh = p.busy === id;
  return html`<article class="card source-card stack">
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
      <span>${s.source_type === "json" ? "JSON / API" : "Web page"}</span
      ><span>${s.entity_count} sensor${s.entity_count === 1 ? "" : "s"}</span>
      <span>Every ${s.scan_interval} min</span
      ><span>Last success: ${h.last ? new Date(h.last).toLocaleString() : "Never"}</span>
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
                      ? " They remain valid until " + new Date(h.expires).toLocaleString() + "."
                      : "")
                  : (h.expired ? "The retained-value age limit has been reached. " : "") +
                    "The sensors are unavailable until the source recovers."
              }
            </p>
            ${s.source_error ? html`<p>${s.source_error}</p>` : nothing}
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
                    <p>${issue.error}</p>
                    <code>${issue.target}</code>
                  </div>
                  <button
                    ?disabled=${busy}
                    @click=${() => p.open(s, issue.repairable ? "repair" : "edit", issue.repairable ? issue : null)}
                  >
                    ${issue.repairable ? "Repair" : "Use Edit"}
                  </button>
                </div>`,
            )}
          </div>`
        : nothing
    }
    <div class="actions">
      <button ?disabled=${busy || s.state !== "loaded"} @click=${() => p.refresh(s)}>
        ${refresh ? "Refreshing…" : s.source_available ? "Refresh now" : "Try now"}
      </button>
      <button ?disabled=${busy} @click=${() => p.open(s, "edit")}>Edit</button>
      <button class="quiet" ?disabled=${busy} @click=${() => p.open(s, "duplicate")}>Duplicate</button>
      <button class="quiet" ?disabled=${busy} @click=${() => p.exportSource(s)}>Export</button>
      <div class="spacer"></div>
      <button
        class="quiet danger"
        ?disabled=${busy}
        @click=${() => {
          p.deleting = id;
          p.requestUpdate();
        }}
      >
        Delete
      </button>
    </div>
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

export function sources(p) {
  return html`<div class="head">
      <h2>Configured sources</h2>
      <div class="actions">
        <button ?disabled=${!!p.busy} @click=${() => p.share("import")}>Import</button>
        <button class="primary" ?disabled=${!!p.busy} @click=${() => p.transition("create")}>
          Add source
        </button>
      </div>
    </div>
    ${error(p.listError)}${error(p.actionError)}${status(p.message)}
    ${
      p.sharing
        ? html`<section class="card stack">
            <h3>${p.sharing === "import" ? "Import a source" : "Share this setup"}</h3>
            <p>
              The file contains names and extraction rules. The address, headers, body, credentials and
              TLS settings are left out. Check names, selectors and filter values for private information
              before sharing.
            </p>
            ${p.sharing === "import" ? html`<input aria-label="Recipe file" type="file" accept=".json,application/json" @change=${(e) => p.readFile(e.target.files[0])} />` : nothing}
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
    ${repeat(
      p.items,
      (s) => s.entry_id,
      (s) => sourceCard(p, s),
    )}
    ${
      !p.items.length && !p.loadingList && !p.listError
        ? html`<section class="card stack empty">
            <div class="empty-icon"><ha-icon icon="mdi:web-box"></ha-icon></div>
            <h3>No Web Data Assistant sources have been created yet.</h3>
            <p class="muted">
              Add a JSON API or a web page to start tracking readings in Home Assistant.
            </p>
          </section>`
        : nothing
    } `;
}
