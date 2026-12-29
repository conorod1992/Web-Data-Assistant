import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { input, select, check, settings, listFields } from "./controls.js";
import { pathLabel, part } from "./draft.js";

function jsonTree(panel, draft, values) {
  function row(item) {
    const checked = draft.fields.some((r) => r.path === item.path);
    return html`<label class="json-row"
      ><input
        class="json-check"
        type="checkbox"
        data-path=${item.path}
        .checked=${checked}
        @change=${(e) => {
          draft.select(item, e.target.checked);
          panel.touch();
        }}
      />
      <span>${item.display_path || pathLabel(item.path)}</span>
      <code class=${item.stored ? "muted" : ""}>${item.preview}</code>
    </label>`;
  }
  if (draft.filter)
    return html`<div class="results">
      ${values.map(row)}${!values.length ? "No matching values." : nothing}
    </div>`;
  const root = { children: new Map(), items: [] };
  const nodes = new Set(draft.nodes.map((n) => n.path));
  for (const item of values) {
    const parts = item.path.split("/").slice(1, -1);
    let node = root,
      path = "";
    for (const segment of parts) {
      path += "/" + segment;
      if (!node.children.has(path))
        node.children.set(path, {
          children: new Map(),
          items: [],
          path,
          label: /^\d+$/.test(segment) ? "[" + segment + "]" : part(segment),
        });
      node = node.children.get(path);
    }
    node.items.push(item);
  }
  function section(node, level) {
    return html`${repeat(
      [...node.children.values()],
      (child) => child.path,
      (child) =>
        html`<details ?open=${level === 0}>
          <summary>${child.label}</summary>
          ${
            nodes.has(child.path)
              ? html`<button
                  class="json-use-object"
                  data-object-path=${child.path}
                  @click=${() => {
                    draft.chooseObject(child.path);
                    panel.touch();
                  }}
                >
                  Use as attribute group
                </button>`
              : nothing
          }
          ${section(child, level + 1)}
        </details>`,
    )}
    ${repeat(node.items, (item) => item.path, row)}`;
  }
  return html`<div class="json-tree">${section(root, 0)}</div>`;
}

function remove(panel, draft, row) {
  return html`<button
    class="quiet danger"
    @click=${() => {
      draft.remove(row);
      panel.touch();
    }}
  >
    Remove
  </button>`;
}

function pathField(panel, draft, row) {
  return input("JSON path", row.path, (v) => {
    // The tree caches its own rows. A separate document or list sensor may
    // share the path, but must never become the row for a new tree selection.
    if (draft.savedFields.get(row.path) === row) draft.savedFields.delete(row.path);
    row.path = v;
    row.sample = draft.result?.values.find((item) => item.path === v);
    if (draft.fields.includes(row)) draft.savedFields.set(v, row);
    panel.touch();
  });
}

function attributes(panel, draft) {
  const object = draft.jsonMode === "object";
  const choose = (row) => {
    draft.stateRow = row;
    panel.touch();
  };
  const fields = draft.fields;
  return html` ${
      object
        ? html`
            <p>Nested objects and arrays remain structured. You can remove individual fields below.</p>
            ${draft.nodes.find((n) => n.path === draft.objectPath)?.truncated ? html`<p class="notice warning">This object is too large to show all fields. Only the listed paths will be imported.</p>` : nothing}
            ${
              draft.nodes.some((n) => n.path === draft.objectPath) || draft.objectPath
                ? select(
                    "Object to import",
                    draft.objectPath,
                    Object.fromEntries([
                      [draft.objectPath, draft.objectPath || "Root object"],
                      ...draft.nodes.map((n) => [n.path, n.path || "Root object"]),
                    ]),
                    (v) => {
                      draft.chooseObject(v);
                      panel.touch();
                    },
                  )
                : html`<h3>Import response as one structured attribute</h3>`
            }
          `
        : nothing
    }
    ${
      draft.aggregate
        ? input("Aggregate sensor name", draft.aggregate.name, (v) => {
            draft.aggregate.name = v;
            panel.touch();
          })
        : nothing
    }
    <label class="check"
      ><input type="radio" name="state" .checked=${!draft.stateRow} @change=${() => choose(null)} />Use
      “Loaded” as the state</label
    >
    ${repeat(
      fields,
      (row) => row,
      (row) => {
        const label = row.sample?.display_path || pathLabel(row.path);
        const structured = ["dict", "list"].includes(row.sample?.value_type);
        return html`<div class="sensor-review-row root-field stack">
          <div class="head">
            ${
              structured
                ? html`<strong>${row.attributeName}</strong>`
                : html`<label class="check">
                    <input
                      type="radio"
                      name="state"
                      class=${object ? "json-object-state" : "json-state"}
                      value=${row.path}
                      .checked=${row === draft.stateRow}
                      @change=${() => choose(row)}
                    />
                    <strong>${object ? part(row.path.split("/").at(-1)) : label}</strong>
                  </label>`
            }
            ${remove(panel, draft, row)}
          </div>
          ${row.sample ? html`<code>${row.sample.preview}</code>` : nothing}
          ${
            row !== draft.stateRow
              ? html`<div class="grid">
                  ${input("Attribute name", row.attributeName, (v) => {
                    row.attributeName = v;
                    panel.touch();
                  })}
                  ${check("Optional if missing", row.optional, (v) => {
                    row.optional = v;
                    panel.touch();
                  })}
                </div>`
              : settings(panel, row, "state")
          }
          ${pathField(panel, draft, row)}
        </div>`;
      },
    )}
    <button
      @click=${() => {
        draft.fields.push({
          path: "",
          name: "Field",
          value_type: "text",
          attributeName: "field_" + (fields.length + 1),
          optional: true,
        });
        panel.touch();
      }}
    >
      Add attribute path
    </button>`;
}

export function jsonView(p, d) {
  const repair = d.mode === "repair";
  const search = d.filter.toLowerCase();
  const values = d.values.filter((v) =>
    [v.path, v.display_path, v.preview].some((t) =>
      String(t || "")
        .toLowerCase()
        .includes(search),
    ),
  );
  const filter = input(
    repair ? "Search replacements" : "Search values",
    d.filter,
    (v) => {
      d.filter = v;
      p.requestUpdate();
    },
    {
      id: repair ? "repair-json-filter" : "json-filter",
      type: "search",
      placeholder: "Search paths or current values",
    },
  );
  if (repair)
    return html`<section class="card stack">
      <h2>2. Choose the replacement value</h2>
      <p>Current stored path: <code>${d.repairEntity.path || "(root)"}</code></p>
      ${filter}
      <div class="results">
        ${values.map(
          (v) =>
            html`<label class="repair-option">
              <input
                type="radio"
                name="replacement"
                value=${v.path}
                .checked=${v.path === d.replacement}
                @change=${() => {
                  d.replacement = v.path;
                  p.touch();
                }}
              />
              ${v.display_path}<code>${v.preview}</code></label
            >`,
        )}
      </div>
    </section>`;
  if (!d.result && !d.selectedRows.length && !d.original.length)
    return html`<section class="card stack">
      <h2>2. Choose readings</h2>
      <p class="muted">Show readings to browse available values.</p>
    </section>`;
  const separate = d.jsonMode === "values";
  const object = d.jsonMode === "object";
  const setMode = (mode) => {
    if (mode === d.jsonMode) return;
    if (mode === "object") d.chooseObject("");
    else {
      d.jsonMode = mode;
      for (const row of d.fields) {
        if (!row.key) row.key = d.newKey(row.path);
        if (mode === "values" && ["dict", "list"].includes(row.sample?.value_type))
          row.value_type = "json";
      }
    }
    p.touch();
  };
  return html`<section class="card stack">
    <h2>2. Choose readings</h2>
    ${!d.result ? html`<p class="muted">Editing stored paths. Show readings for live samples or edit the paths directly.</p>` : nothing}
    <div class="tabs">
      ${Object.entries({
        values: "Create a sensor for each value",
        aggregate: "Group readings on one sensor",
        object: "Keep a complete group of data",
      }).map(
        ([v, label]) =>
          html` <button
            class=${v === d.jsonMode ? "active" : ""}
            aria-pressed=${v === d.jsonMode}
            ?disabled=${v === "object" && !d.result && !object}
            @click=${() => setMode(v)}
          >
            ${label}
          </button>`,
      )}
    </div>
    ${d.outdated ? html`<p class="notice warning">The connection changed. Show readings to refresh samples. Your selections will be kept.</p>` : nothing}
    ${d.result?.truncated ? html`<p class="notice warning">This response contains more than 250 scalar values or unusually long paths. The preview is limited. You can still add a path manually.</p>` : nothing}
    ${
      !object
        ? html`${filter}
            <small>${d.fields.length} value${d.fields.length === 1 ? "" : "s"} selected.</small>
            ${jsonTree(p, d, values)} `
        : nothing
    }
    ${
      separate
        ? html`${repeat(
              d.fields,
              (row) => row,
              (row) =>
                html`<div class="sensor-review-row stack">
                  <div class="head">
                    <strong>${row.sample?.display_path || pathLabel(row.path)}</strong
                    >${remove(p, d, row)}
                  </div>
                  ${settings(p, row)} ${pathField(p, d, row)}
                </div>`,
            )}
            <div>
              <button
                @click=${() => {
                  d.fields.push({
                    key: d.newKey("reading"),
                    path: "",
                    name: "Reading",
                    attributeName: "reading",
                    value_type: "text",
                  });
                  p.touch();
                }}
              >
                Add JSON path
              </button>
            </div> `
        : attributes(p, d)
    }
    ${repeat(
      d.extra,
      (row) => row,
      (row) =>
        html`<div class="group stack">
          <div class="head">
            <h3>${row.operation ? "List sensor" : "Stored JSON sensor"}</h3>
            ${remove(p, d, row)}
          </div>
          ${row.operation ? listFields(p, row) : pathField(p, d, row)} ${settings(p, row)}
          ${
            row.attributes
              ? Object.entries(row.attributes).map(
                  ([name, path]) =>
                    html`<div class="head">
                      ${input("Attribute path · " + name, path, (v) => {
                        row.attributes[name] = v;
                        p.touch();
                      })}
                      ${check("Optional if missing", row.optional_attributes?.includes(name), (v) => {
                        const optional = new Set(row.optional_attributes);
                        v ? optional.add(name) : optional.delete(name);
                        row.optional_attributes = [...optional];
                        p.touch();
                      })}
                      <button
                        @click=${() => {
                          delete row.attributes[name];
                          row.optional_attributes = row.optional_attributes?.filter((k) => k !== name);
                          p.touch();
                        }}
                      >
                        Remove attribute
                      </button>
                    </div>`,
                )
              : nothing
          }
        </div>`,
    )}
    <details class="list-tools">
      <summary>Pick list items by content or calculate a result</summary>
      <div class="stack">
        <p>
          Choose an array, then filter items or select a result. For example, match /name to Dublin and
          return /temperature. Use Test readings to check the result.
        </p>
        ${d.result?.arrays?.map((a) => html`<button @click=${() => addList(p, d, a.path)}>Use ${a.path || "root array"} · ${a.length} items ${a.fields?.join(", ")}</button>`)}
        <button @click=${() => addList(p, d, "")}>Add list sensor</button>
      </div>
    </details>
  </section>`;
}

function addList(p, d, path) {
  d.extra.push({
    key: d.newKey(path || "list"),
    name: "List value",
    value_type: "text",
    operation: "first",
    path,
  });
  p.touch();
}
