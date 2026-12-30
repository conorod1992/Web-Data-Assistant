import { html, nothing } from "lit";
import { input, select } from "./controls.js";
import { readingLabel } from "./guidance.js";

// Matching by content produces a stable filter even if the API reorders its list.
function listPicker(g) {
  const { d, p, lists, list, field, record } = g;
  if (!lists.length) return nothing;
  const available = list && list.rows;
  return html`<details class="choose-list" ?open=${Boolean(field)}>
    <summary>Follow an item by name</summary>
    <div class="stack">
      <p>
        Track the same place or item even when the order changes. Choose a field that identifies it
        uniquely.
      </p>
      ${
        !list
          ? lists.map(
              (item) =>
                html`<button @click=${() => g.setList(item)}>
                  Choose from ${item.path ? readingLabel(item.path).title : "this list"} ·
                  ${item.rows.length} items
                </button>`,
            )
          : html` ${
                lists.length > 1
                  ? html`<button
                      @click=${() => {
                        g.list = null;
                        p.requestUpdate();
                      }}
                    >
                      Change list
                    </button>`
                  : nothing
              }
              ${select("Identify items by", field, Object.fromEntries(list.keys.map((k) => [k, readingLabel(k).title])), (v) => g.setList(list, v))}
              <label class="field"
                >Which item?
                <select
                  aria-label="Which item?"
                  @change=${(e) => {
                    g.record = available[e.target.value];
                    p.requestUpdate();
                  }}
                >
                  <option disabled .selected=${!record}>Choose an item</option>
                  ${available.map((item, i) => html`<option value=${i} .selected=${record === item}>${item.get(field).preview}</option>`)}
                </select>
              </label>
              ${
                record
                  ? html`<strong>Choose readings from ${record.get(field).preview}</strong> ${[...record]
                        .filter(([key]) => key !== field)
                        .map(([key, sample]) => {
                          const same = (row) =>
                            row.path === list.path &&
                            row.item_path === key &&
                            row.filter_path === field &&
                            row.filter_value === record.get(field).preview;
                          const found = d.extra.find(same);
                          const disabled = d.alreadyAdded(
                            {
                              path: list.path,
                              operation: "unique",
                              item_path: key,
                              filter_path: field,
                              filter_value: record.get(field).preview,
                            },
                            sample.preview,
                          );
                          return html`<label class="json-row"
                            ><input
                              type="checkbox"
                              ?disabled=${disabled}
                              .checked=${!!found}
                              @change=${() => {
                                if (found) {
                                  d.remove(found);
                                  p.touch();
                                } else g.addField(sample);
                              }}
                            />
                            ${readingLabel(key).title}<strong>${sample.preview}</strong>${disabled ? "Already added" : nothing}</label
                          >`;
                        })}`
                  : nothing
              }`
      }
    </div>
  </details>`;
}

function filter(g) {
  return input(
    "Search readings",
    g.query,
    (v) => {
      g.query = v;
      g.p.requestUpdate();
    },
    { type: "search", placeholder: "Search by name or value" },
  );
}

function matches(g) {
  const { d } = g;
  const options = d.matches.filter((m) =>
    (m.text + " " + m.context).toLowerCase().includes(g.query.toLowerCase()),
  );
  return html` <p>
      ${d.matches.length === 1 ? "Check the value and the text around it, then choose the reading." : "We found more than one possibility. Choose the value with the right surrounding text."}
    </p>
    ${d.matches.length > 4 ? filter(g) : nothing}
    ${
      options.length
        ? options.map((m) => {
            const rating = m.candidates?.[0]?.stability;
            const added = d.alreadyAdded(m, m.text);
            return html`<div class="stack">
              <button class="pick" ?disabled=${added} @click=${() => g.pick(m)}>
                <strong>${m.text}</strong><span>${m.hidden ? "Hidden on the page · " : ""}${m.context}</span>
                <span
                  >${added ? "Already added" : d.matches.length === 1 ? "Use this reading →" : "Choose →"}</span
                >
              </button>
              ${
                rating === "strong"
                  ? html`<small class="value-preview"
                      >This page has a clear marker for the value.</small
                    >`
                  : rating === "moderate"
                    ? html`<small
                        >This match depends on the page layout. Check that the surrounding text looks
                        right.</small
                      >`
                    : rating === "fragile"
                      ? html`<p class="notice warning">
                          This reading depends on its position. Check it again if the page layout
                          changes.
                        </p>`
                      : nothing
              }
              ${
                g.example
                  ? nothing
                  : html`<details>
                      <summary>How was this found?</summary>
                      <p>
                        Home Assistant checks this part of the page on each update. You can change the
                        matching rule in the full editor.
                      </p>
                      <code>${m.selector}</code>
                    </details>`
              }
            </div>`;
          })
        : html`<p role="status">No readings match your search. Clear the search to see them all.</p>`
    }`;
}

export function selection(g) {
  const { d } = g;
  if (g.page) return matches(g);
  const values = d.result.values.filter((sample) =>
    (sample.path + " " + sample.preview + " " + readingLabel(sample.path).title)
      .toLowerCase()
      .includes(g.query.toLowerCase()),
  );
  const choices = html` ${d.result.values.length > 5 ? filter(g) : nothing}
    <div class="stack choices">
      ${
        values.length
          ? values.map((sample) => {
              const { title, location } = readingLabel(sample.path);
              const disabled = d.alreadyAdded(sample, sample.preview);
              return html`<label class="choice">
                <input
                  type="checkbox"
                  ?disabled=${disabled}
                  .checked=${d.fields.some((row) => row.path === sample.path)}
                  @change=${(e) => g.toggle(sample, e.target.checked)}
                />
                <span>${title}<small>${disabled ? "Already added" : location}</small></span
                ><strong>${sample.preview}</strong>
              </label>`;
            })
          : html`<p role="status">No readings match your search. Try another word.</p>`
      }
    </div>`;
  return html`
    <p>Choose one or more readings. Each gets its own sensor, and they share one check for updates.</p>
    ${d.result.truncated ? html`<p class="notice warning">Only part of this response fits in the preview. Use the full editor for a missing reading.</p>` : nothing}
    ${listPicker(g)}
    ${
      g.list
        ? html`<details class="other-readings" ?open=${d.fields.length > 0}>
            <summary>Other readings and fixed positions</summary>
            <p>
              These readings follow a position in the list. If the order changes you may get a different
              item.
            </p>
            ${choices}
          </details>`
        : choices
    }
    ${d.extra.map(
      (row) =>
        html`<div class="head">
          <strong>${row.name} · follows ${row.filter_value}</strong
          ><button
            @click=${() => {
              d.remove(row);
              g.p.touch();
            }}
          >
            Remove
          </button>
        </div>`,
    )}
    <div role="status" class="muted">${d.selectedRows.length} selected</div>
  `;
}
