import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import "./selector.js";
import { input, select, settings, status, error, check, listFields } from "./controls.js";
import { dataType, operations, setOperation, sameReading } from "./draft.js";
import { suggestedFormat, needsFormat } from "./metadata.js";
import { request } from "./request.js";

export function choose(p, d, match, preserve = false) {
  if (!preserve && d.hasPendingEdits) {
    if (d.selected === match) return;
    if (!confirm("Replace the reading you’re setting up? Its name and settings will be lost.")) return;
  }
  if (d.matches.includes(match)) d.outdated = false;
  d.selected = match;
  const row = (preserve && d.pendingPage) || { name: "", value_type: dataType(match.value_type) };
  Object.assign(row, {
    selector: match.selector,
    hiddenTarget: match.hidden,
    index: match.index || 0,
    attribute: match.attribute,
    embedded_path: match.embedded_path,
    expected_match_count: row.operation || row.flexible ? undefined : match.match_count || undefined,
    observedCount: match.match_count || undefined,
    sample: { preview: match.text, value_type: match.value_type },
  });
  d.pendingPage = row;
  d.picker = {
    ...customElements.get("wda-selector-options").createState(match),
    open: preserve && d.picker?.open,
  };
  d.error = "";
  p.touch();
}

export function add(p, d) {
  const row = d.pendingPage;
  const repeated = d.pageRows.some((item) => sameReading(item, row));
  if (repeated) {
    d.error = "That page value has already been added.";
  } else {
    row.key = d.newKey(row.name);
    if (row.value_type === "number") row.number_format ||= suggestedFormat(row);
    d.pageRows.push(row);
    d.matches = [];
    d.selected = null;
    d.pendingPage = null;
    d.picker = null;
    d.error = d.status = d.search = d.pageFilter = "";
  }
  p.touch();
}

function matchMode(p, row, repair = false) {
  if (row.embedded_path != null)
    return html`
      <code>Embedded JSON · ${row.embedded_path || "(root)"}</code>
      ${check("Use an embedded list", Boolean(row.operation), (enabled) => {
        if (enabled) {
          row.scalarPath = row.embedded_path;
          const match = row.scalarPath.match(/^(.*?)\/\d+(\/.*)?$/);
          row.operation = "first";
          row.embedded_path = match?.[1] ?? row.scalarPath;
          row.item_path = match?.[2] ?? "";
        } else {
          row.operation = undefined;
          row.embedded_path = row.scalarPath ?? row.embedded_path;
          row.filter_path = row.filter_value = row.item_path = undefined;
        }
        p.touch();
      })}
      ${row.operation ? listFields(p, row, true) : nothing}
    `;
  const count = row.expected_match_count ?? row.observedCount;
  const modes = {
    ...(count != null ? { strict: count ? "Strict · expect " + count + " matches" : "Strict" } : {}),
    flexible: "Flexible · keep index",
    ...(repair ? {} : operations),
  };
  return html`${select(
      "When the list changes",
      row.operation || (row.expected_match_count != null ? "strict" : "flexible"),
      modes,
      (v) => {
        row.observedCount = count;
        row.flexible = v === "flexible";
        row.expected_match_count = v === "strict" ? count : undefined;
        setOperation(row, operations[v] ? v : undefined);
        if (row.operation && row.hiddenTarget) row.include_hidden ??= true;
        p.touch();
      },
    )}
    ${row.operation && !row.attribute ? check("Include hidden matches", !!row.include_hidden, (value) => {
      row.include_hidden = value;
      p.touch();
    }) : nothing}
    <small
      >${repair ? "Flexible keeps this index as matches are added or removed." : "Choose First for a changing list such as headlines. Strict stops if the match count changes. Flexible keeps the selected index."}</small
    >`;
}

function pageRow(p, d, row) {
  const update = (k, v) => {
    row[k] = v;
    row.sample = null;
    p.touch();
  };
  return html`<article class="scrape-value stack">
    <div class="head">
      <code>${row.selector} · ${row.attribute || "text"}</code>
      <button
        class="danger quiet"
        @click=${() => {
          d.remove(row);
          p.touch();
        }}
      >
        Remove
      </button>
    </div>
    ${settings(p, row, "page")} ${matchMode(p, row)}
    <details>
      <summary>Edit extraction</summary>
      <div class="stack">
        ${input("Stored selector", row.selector, (v) => update("selector", v))}
        ${row.embedded_path == null ? input("Attribute to read", row.attribute, (v) => update("attribute", v), { placeholder: "Leave empty for text" }) : row.operation ? nothing : input("Embedded JSON path", row.embedded_path, (v) => update("embedded_path", v))}
        ${!row.operation || row.embedded_path != null ? input("Stored match index", row.index, (v) => update("index", v), { type: "number", min: 0 }) : nothing}
        ${row.expected_match_count != null ? input("Number of matching items", row.expected_match_count, (v) => update("expected_match_count", v), { type: "number", min: 1 }) : nothing}
      </div>
    </details>
  </article>`;
}

export async function searchPage(p, d, embedded = false) {
  if (d.loading) return;
  const id = ++d.seq;
  d.pageFilter = d.error = d.status = "";
  if (!d.hasPendingEdits) d.selected = d.pendingPage = d.picker = null;
  d.matches = [];
  d.loading = true;
  d.discovering = embedded;
  p.requestUpdate();
  try {
    const search_text = d.search.trim();
    if (!embedded && !search_text) throw Error("Enter the current text or value to find.");
    const result = await p.hass.callWS({
      type: "web_data_assistant/" + (embedded ? "discover_page_data" : "search_html"),
      ...request(d.form),
      ...(embedded ? {} : { search_text }),
    });
    if (d !== p.draft || id !== d.seq) return;
    d.matches = result.matches;
    if (!d.hasPendingEdits) d.outdated = false;
    d.pageRows.forEach((row) => (row.sample = null));
    d.status = d.matches.length
      ? "Found " + d.matches.length + " specific match" + (d.matches.length === 1 ? "" : "es") + "."
      : embedded
        ? "No JSON blocks or supported attributes were found."
        : "That text was not found in the page response. Try a shorter phrase or look for embedded data.";
    if (d.matches.length === 1 && !d.matches[0].hidden && !d.hasPendingEdits) choose(p, d, d.matches[0]);
  } catch (e) {
    if (id === d.seq) d.error = e.message || "Unable to search the page.";
  } finally {
    if (id === d.seq) {
      d.loading = false;
      p.requestUpdate();
    }
  }
}

export function pageView(p, d) {
  const repair = d.mode === "repair";
  d.picker ||= customElements.get("wda-selector-options").createState(d.selected);
  return html`<section class="card stack">
    <h2>${repair ? "2. Find the replacement value" : "2. Choose values from this page"}</h2>
    ${input(
      "Current text or value",
      d.search,
      (v) => {
        d.search = v;
        if (d.loading && !d.discovering) {
          d.seq++;
          d.loading = false;
          p.requestUpdate();
        }
      },
      { placeholder: "e.g. 14.6 °C", limit: 500 },
    )}
    <div class="actions">
      <button class="primary" ?disabled=${d.loading} @click=${() => searchPage(p, d)}>
        Find matches
      </button>
      ${!repair ? html`<button ?disabled=${d.loading} @click=${() => searchPage(p, d, true)}>Look for hidden data</button>` : nothing}
    </div>
    ${!repair ? html`<small>Find JSON blocks, links, input values, images, dates and metadata in the returned HTML. Page scripts are never executed.</small>` : nothing}
    ${status(d.loading ? "Reading the page…" : d.status)}
    ${d.outdated ? html`<p class="notice warning">The connection changed. Search again to refresh the sample from this page.</p>` : nothing}
    ${
      d.matches.length > 1 || (d.matches.length === 1 && d.selected !== d.matches[0])
        ? html` ${
              d.discovering
                ? input(
                    "Filter embedded data",
                    d.pageFilter,
                    (v) => {
                      d.pageFilter = v;
                      p.requestUpdate();
                    },
                    { type: "search" },
                  )
                : nothing
            }
            <div class="results">
              ${d.matches
                .filter((m) =>
                  (m.text + " " + m.context).toLowerCase().includes(d.pageFilter.toLowerCase()),
                )
                .map(
                  (m) =>
                    html` <button
                      class=${d.selected === m ? "match active" : "match"}
                      @click=${() => choose(p, d, m)}
                    >
                      <strong>${m.text}</strong><span>${m.hidden ? "Hidden on the page · " : ""}${m.context}</span>
                    </button>`,
                )}
            </div>`
        : nothing
    }
    ${
      !repair && d.selected
        ? html`<h3>Add this value as a sensor</h3>
            <code>${d.selected.text}</code>
            ${settings(p, d.pendingPage, "draft")} ${matchMode(p, d.pendingPage)}`
        : nothing
    }
    ${repair && d.selected ? matchMode(p, d.pendingPage, true) : nothing}
    ${
      d.selected?.embedded_path == null
        ? html`<wda-selector-options
            .settings=${{ match: d.selected, attribute: d.repairEntity?.attribute, state: d.picker, hass: p.hass, repair, request: () => request(d.form), disabled: Boolean(d.loading || d.saving) }}
            @selector-chosen=${(e) => choose(p, d, e.detail, true)}
          ></wda-selector-options>`
        : nothing
    }
    ${error(d.error)}
    ${!repair && d.selected ? html`<div><button class="primary" ?disabled=${d.loading || !d.pendingPage.name.trim() || needsFormat(d.pendingPage)} @click=${() => add(p, d)}>Add sensor</button></div>` : nothing}
    ${
      d.pageRows.length
        ? html`<h3>Values from this page</h3>
            ${repeat(
              d.pageRows,
              (row) => row,
              (row) => pageRow(p, d, row),
            )}`
        : nothing
    }
  </section>`;
}
