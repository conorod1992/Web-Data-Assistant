import { html, nothing } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { behaviour, connectionOptions, error, input, requestWarnings, settings } from "./controls.js";
import { classes, resolved } from "./metadata.js";
import { examples } from "./examples.js";
import { advice, displayValue, timingError } from "./guidance.js";
import { selection } from "./pick.js";
import { dayLink, httpAddress } from "./request.js";

const paths = {
  page: "M4 4h16v16H4zM4 9h16M8 13h8m-8 3h5",
  service: "M4 19V5m0 14h16M8 15v-4m5 4V5m5 10V8",
  import: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  example: "M7 4v16l12-8z",
};
function option(icon, title, detail, action) {
  return html`<button class="option" @click=${action}>
    <span class="symbol"
      ><svg
        viewBox="0 0 24 24"
        width="24"
        height="24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d=${paths[icon]} /></svg
    ></span>
    <span><strong>${title}</strong><small>${detail}</small></span
    ><span aria-hidden="true">→</span>
  </button>`;
}

function welcome(g) {
  const { p } = g;
  if (g.step === -1)
    return html`<h2 tabindex="-1">Try an example</h2>
      <p>Practise with sample readings. No website is contacted and nothing will be saved.</p>
      ${examples.map((e) => option("example", e.title, e.site, () => g.tryExample(e)))}
      <button @click=${() => g.go(0)}>Back</button>`;
  return html`<h2 tabindex="-1">Where can you see the value?</h2>
    <p>Pick a starting point. Home Assistant will check for changes and update your sensor.</p>
    ${option("page", "On a website", "I can see a price, temperature or some text on a page.", () => g.start("scrape"))}
    ${option("service", "In a data link", "A service gave me a link to a list of readings.", () => g.start("json"))}
    ${option("import", "Import a setup", "Someone shared a Web Data Assistant file with me.", () => {
      p.leave();
      if (!p.draft) p.share("import");
    })}
    <details>
      <summary>Which one should I choose?</summary>
      <p>
        If you normally visit a site to check the value, choose a website. If the link shows names,
        numbers and brackets, choose a data link. Your provider may call it an API or JSON feed.
      </p>
    </details>
    <div class="actions">
      <button
        @click=${() => {
          if (p.canLeave()) p.begin(-1);
        }}
      >
        Try an example
      </button>
      <button class="quiet" @click=${() => g.fullEditor()}>Full editor</button>
    </div>`;
}

function connect(g) {
  const { d, p, page, example } = g;
  const f = d.form;
  const label = page ? "Website address" : "Data link";
  return html`
    <p>
      ${page ? "Copy the page address and a value exactly as you see it today. Your sensor will follow the reading as it changes." : "Paste the link from your provider. We’ll show you what you can track."}
    </p>
    ${
      d.append
        ? html`<strong>Adding to ${f.source_name}</strong>`
        : input(
            label,
            f.url,
            (v) => {
              f.url = v;
              p.requestChanged(d);
            },
            { type: "url", placeholder: "https://", readonly: example },
          )
    }
    ${
      page
        ? html`${input(
            "Value on the page",
            d.search,
            (v) => {
              d.search = v;
              p.requestChanged(d);
            },
            { limit: 500, placeholder: "For example, 14.6 °C", readonly: example },
          )}
          ${!example && !d.append && httpAddress(f.url) ? html`<a href=${dayLink(f.url, p.hass)} target="_blank" rel="noopener noreferrer">Open website in a new tab ↗</a>` : nothing} `
        : nothing
    }
    ${
      !example && !d.append
        ? html`<details class="connection">
            <summary>Connection options</summary>
            <div class="stack">
              <p class="hint">
                Only needed if your provider requires an access key, today’s date or a special request.
              </p>
              ${connectionOptions(p, d)}
            </div>
          </details>`
        : nothing
    }
    ${requestWarnings(d)}
    ${
      page && !example
        ? html`<details ?open=${g.missing}>
            <summary>Can’t see the reading?</summary>
            <p>
              Some pages load their text later. Home Assistant can also look for data stored inside the
              page, including links, dates and prices.
            </p>
            <button @click=${() => g.connect(true)}>Look for hidden data</button>
          </details>`
        : nothing
    }
  `;
}

const devices = Object.fromEntries(classes);
function personalise(g) {
  return html`<p>Give each sensor a name you will recognise on your dashboard.</p>
    ${g.d.selectedRows.map((row) => {
      const meta = resolved(row);
      return html`<article class="setup-reading stack">
        <div class="head">
          <strong class="quantity">${row.sample.preview}</strong>
          ${meta.device_class || meta.state_class ? html`<span class="tag">${[devices[meta.device_class], meta.state_class && "Statistics enabled"].filter(Boolean).join(" · ")}</span>` : nothing}
        </div>
        ${
          g.example
            ? input(
                "Sensor name",
                row.name,
                (v) => {
                  row.name = v;
                  g.p.touch();
                },
                { limit: 150 },
              )
            : settings(g.p, row, "guide")
        }
        ${g.d.sample && Object.hasOwn(g.d.sample.errors, row.key) ? problem(g, g.d.sample.errors[row.key], row) : nothing}
      </article>`;
    })}`;
}

function review(g) {
  const { d, p } = g,
    f = d.form;
  return html`
    ${d.selectedRows.map((row) => {
      const empty = !g.example && g.reviewSample.empty_keys?.includes(row.key);
      const value = g.example
        ? row.sample.preview
        : displayValue(row.value_type, g.reviewSample.values[row.key]);
      return html`<article class="result">
        <span>${row.name}</span>
        <strong>${value}${!g.example && row.unit && !empty ? " " + row.unit : ""}</strong>
        ${empty ? html`<small>This reading is empty. Home Assistant will check again on the next update.</small>` : nothing}
      </article>`;
    })}
    <p>${d.append ? "These readings will be added to" : "From"} <strong>${f.source_name}</strong></p>
    <p>
      Check every ${f.scan_interval} min.
      ${f.failure_mode !== "unavailable" ? "Keep the last reading" + (f.max_stale_minutes ? " for up to " + f.max_stale_minutes + " min" : "") + (f.failure_mode === "keep_last_reading" ? " if the website or reading fails." : " while offline.") : "Mark unavailable while offline."}
    </p>
    ${
      !d.append
        ? html`<details>
            <summary>Change update settings</summary>
            ${behaviour(p, d)}
            ${
              !g.example
                ? input(
                    "Website or service name",
                    f.source_name,
                    (v) => {
                      f.source_name = v;
                      p.touch();
                    },
                    { limit: 100 },
                  )
                : nothing
            }
          </details>`
        : nothing
    }
    ${f.method === "POST" ? html`<p class="notice warning">Saving sends another request. Use a read-only service.</p>` : nothing}
  `;
}

function problem(g, message, row) {
  const code = row ? g.d.sample.error_codes?.[row.key] : g.d.saveCode;
  if (g.missing || message.startsWith("Enter ") || message.startsWith("This link did not"))
    return error(message);
  return html`<div role="alert" class="notice error stack">
    <strong>${advice(message, code)}</strong>
    ${code === "invalid_unit" || code === "settings" || code === "validation_failed" ? html`<p>${message}</p>` : nothing}
    <details>
      <summary>Technical details</summary>
      <p>${message}</p>
    </details>
    ${g.step === 1 && g.d.append ? html`<p>To change the address or sign-in details, cancel and choose Edit on the source.</p>` : nothing}
    ${
      code === "missing_reading"
        ? html`<button @click=${() => g.go(2)}>Choose another reading</button>`
        : row?.value_type === "number"
          ? html`<button
              @click=${(e) => {
                const options = e.currentTarget.closest("article").querySelector(".reading-options");
                options.open = true;
                options.querySelector('[aria-label="Number format"]').focus();
              }}
            >
              Choose number format
            </button>`
          : nothing
    }
    ${
      g.step === 1 && !g.d.append
        ? html`<button
            @click=${() => {
              const options = g.p.renderRoot.querySelector(".connection");
              options.open = true;
              const settings = options.querySelector(".request-settings");
              settings.open = true;
              settings.querySelector("summary").focus();
            }}
          >
            Check connection settings
          </button>`
        : nothing
    }
  </div>`;
}

function heading(g) {
  switch (g.step) {
    case 1:
      return g.page ? "What do you want to track?" : "Where is your data?";
    case 2:
      return g.page ? "Which value is right?" : "Choose your readings";
    case 3:
      return g.d.selectedRows.length > 1 ? "Name your sensors" : "Name your sensor";
    case 4:
      return "Does everything look right?";
  }
}

function next(g) {
  const { d, p } = g;
  if (d.loading || d.testing || d.saving)
    return html`<span role="status">${d.saving ? "Saving…" : "Checking readings…"}</span>`;
  switch (g.step) {
    case 1:
      return html`<button class="primary" @click=${() => g.connect()}>
        ${d.error ? "Try again" : g.page ? "Find this value" : "Show readings"}
      </button>`;
    case 2:
      return g.page
        ? nothing
        : html`<button class="primary" ?disabled=${!d.selectedRows.length} @click=${() => g.go(3)}>
            Continue
          </button>`;
    case 3:
      return html`<button class="primary" ?disabled=${!!d.validationError()} @click=${() => g.review()}>
        ${g.example ? "Review" : "Check readings"}
      </button>`;
    case 4:
      return html`<button
        class="primary"
        ?disabled=${!!timingError(d.form) || !d.form.source_name.trim()}
        @click=${() => (g.example ? g.go(5) : p.save(d))}
      >
        ${g.example ? "Finish example" : d.append ? "Add to source" : d.entities().length === 1 ? "Create sensor" : "Create sensors"}
      </button>`;
  }
}

export function guide(p, d) {
  const g = d.guide;
  if (g.step <= 0) return html`<section class="guide card stack">${welcome(g)}</section>`;
  if (g.step === 5)
    return html`<section class="guide card stack">
      <h2 tabindex="-1">Example complete</h2>
      <p>
        Nothing was saved. With a real website you can now add this reading to a dashboard or use it in
        an automation.
      </p>
      <button class="primary" @click=${() => p.begin()}>Use my own link</button>
      <button @click=${() => p.begin(-1)}>Try another example</button>
    </section>`;
  const busy = d.saving || d.testing || d.loading;
  return html`<section class="guide">
    <div class="head">
      <strong>Step ${g.step} of 4 · ${g.page ? "Website" : "Data link"}</strong>
      ${g.example ? html`<span class="tag">Practice only · Nothing is saved</span>` : nothing}
    </div>
    <progress max="4" value=${g.step} aria-label="Setup progress"></progress>
    ${keyed(
      g.step,
      html`<fieldset class="card stack" ?disabled=${busy}>
        <h2 tabindex="-1">${heading(g)}</h2>
        ${g.step === 1 ? connect(g) : g.step === 2 ? selection(g) : g.step === 3 ? personalise(g) : review(g)}
        ${
          !g.example && !d.append && g.step <= 2
            ? html`<details>
                <summary>More ways to set up</summary>
                <div class="stack">
                  <p>
                    ${g.page ? "Change the matching rule, choose a list item or track more values." : "The full editor lets you browse the original data, group readings and calculate results."}
                    Your settings will carry over.
                  </p>
                  ${
                    !g.page && g.step === 2
                      ? html`
                          ${
                            d.fields.length > 1
                              ? html`<button @click=${() => g.fullEditor("group")}>
                                    Group selected readings on one sensor
                                  </button>
                                  <small
                                    >The first selected reading becomes the main value. The others appear
                                    in its details.</small
                                  >`
                              : nothing
                          }
                          ${d.result.arrays?.length ? html`<button @click=${() => g.fullEditor("calculate")}>Calculate a total, average or other result</button>` : nothing}
                        `
                      : nothing
                  }
                  <button @click=${() => g.fullEditor()}>Open full editor</button>
                </div>
              </details>`
            : nothing
        }
        ${g.step === 3 ? error(d.validationError()) : nothing}
        ${g.step === 4 ? error(timingError(d.form) || (!d.form.source_name.trim() ? "Give the website or service a name." : "")) : nothing}
        <div class="save">${d.error || d.saveError ? problem(g, d.error || d.saveError) : nothing}</div>
      </fieldset>`,
    )}
    <div class="guide-actions">
      <button
        ?disabled=${d.saving || d.testing}
        @click=${() => {
          if (g.step === 1 && (g.example || d.append)) {
            if (g.example) p.begin(-1);
            else p.leave();
          } else {
            d.seq++;
            d.loading = false;
            g.go(g.step - 1);
          }
        }}
      >
        ${d.append && g.step === 1 ? "Cancel" : "Back"}
      </button>
      ${next(g)}
    </div>
  </section>`;
}
