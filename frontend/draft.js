import { normalizeUnit, resolved, suggestedFormat, needsFormat, numbersIn } from "./metadata.js";
import { request } from "./request.js";

export const slug = (s) =>
  String(s)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 142) || "value";
export const part = (s) => s.replaceAll("~1", "/").replaceAll("~0", "~");
export const pathLabel = (p) =>
  p === ""
    ? "(root)"
    : p
        .slice(1)
        .split("/")
        .map(part)
        .join(".")
        .replace(/\.(\d+)(?=\.|$)/g, "[$1]");
export const dataType = (t) =>
  ({ int: "number", float: "number", number: "number", bool: "boolean", boolean: "boolean" })[t] ||
  "text";
export const numericOp = (op) => ["count", "min", "max", "sum", "average"].includes(op);
export const operations = {
  first: "First",
  last: "Last",
  unique: "Exactly one",
  count: "Count",
  min: "Minimum",
  max: "Maximum",
  sum: "Sum",
  average: "Average",
};
export function setOperation(row, operation) {
  row.operation = operation;
  if (!numericOp(operation)) return;
  if (operation === "count" || row.value_type !== "number") {
    // Counts describe the collection. A class or unit from a selected item
    // (for example a temperature or a door) would describe the wrong value.
    row.unit = "";
    row.device_class = row.state_class = operation === "count" ? "none" : "auto";
  }
  if (operation === "count") {
    row.number_index = row.decimals = null;
    row.pence = false;
    row.number_format = "auto";
  }
  row.value_type = "number";
}

function sameLocation(item, row) {
  return (
    item.selector === row.selector &&
    item.path === row.path &&
    Number(item.index || 0) === Number(row.index || 0) &&
    item.operation === row.operation &&
    !!item.include_hidden === !!row.include_hidden &&
    (item.attribute || "") === (row.attribute || "") &&
    item.embedded_path === row.embedded_path &&
    (item.filter_path ?? null) === (row.filter_path ?? null) &&
    (item.filter_value ?? "") === (row.filter_value ?? "") &&
    (row.operation === "count" || (item.item_path ?? "") === (row.item_path ?? ""))
  );
}

const occurrence = (row) => (row.value_type === "number" ? row.number_index ?? null : null);

export function sameReading(item, row) {
  return sameLocation(item, row) && occurrence(item) === occurrence(row);
}

const title = (text) =>
  text
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .replace(/^./, (c) => c.toUpperCase())
    .slice(0, 150)
    .trim() || "Reading";

function known(entity) {
  return {
    ...entity,
    number_format: entity.number_format || "auto",
    value_type:
      (entity.unit || entity.device_class === "temperature") &&
      (!entity.value_type || entity.value_type === "text")
        ? "number"
        : entity.value_type || "text",
    device_class: entity.device_class || "none",
    state_class: entity.state_class || "none",
  };
}

export function asEntity(row) {
  const { key, name, value_type } = row;
  const item = { key, name: name.trim(), value_type };
  for (const k of ["path", "selector", "attribute", "embedded_path", "operation", "long_text_policy"]) {
    if (row[k] || (["path", "embedded_path"].includes(k) && row[k] === "")) item[k] = row[k];
  }
  if (row.attributes && Object.keys(row.attributes).length) {
    item.attributes = row.attributes;
    if (row.optional_attributes?.length) item.optional_attributes = row.optional_attributes;
  }
  if (row.selector) {
    item.index = Number(row.index || 0);
    if (row.expected_match_count != null) item.expected_match_count = Number(row.expected_match_count);
  }
  if (row.operation) {
    if (row.include_hidden && row.selector && !row.attribute && row.embedded_path == null) item.include_hidden = true;
    if (row.filter_path != null) {
      item.filter_path = row.filter_path;
      item.filter_value = row.filter_value ?? "";
    }
    if (row.item_path && row.operation !== "count") item.item_path = row.item_path;
  }
  if (value_type === "number") {
    if (row.unit?.trim()) item.unit = normalizeUnit(row.unit);
    const format = row.number_format || suggestedFormat(row);
    if (format !== "auto") item.number_format = format;
    if (row.number_index != null) item.number_index = Number(row.number_index);
    if (row.decimals != null && row.decimals !== "") item.decimals = Number(row.decimals);
    if (row.pence) item.pence = true;
    Object.assign(item, resolved(row));
  } else if (
    value_type === "binary" &&
    row.device_class &&
    !["auto", "none"].includes(row.device_class)
  ) {
    item.device_class = row.device_class;
  }
  if (value_type === "binary" || value_type === "boolean") {
    if (row.custom_words_only) item.custom_words_only = true;
    if (row.word_match && row.word_match !== "exact") item.word_match = row.word_match;
    for (const key of ["on_words", "off_words"]) {
      const words = (row[key] || []).map((s) => s.trim()).filter(Boolean);
      if (words.length) item[key] = words;
    }
  }
  if (value_type === "date" && row.date_format && row.date_format !== "iso")
    item.date_format = row.date_format;
  if (value_type === "timestamp" && row.time_format && row.time_format !== "auto")
    item.time_format = row.time_format;
  if (value_type === "timestamp" && row.repeated_hour && row.repeated_hour !== "first")
    item.repeated_hour = row.repeated_hour;
  return item;
}

// A draft owns exactly one lifecycle operation. Discarding the draft also
// discards its target and pending requests, including failed Repair operations.
export class Draft {
  constructor(mode = "create", config = {}, issue = null) {
    this.mode = mode;
    this.target = ["edit", "repair"].includes(mode) ? config.entry_id : null;
    this.baseRevision = config.base_revision;
    if (["edit", "repair"].includes(mode) && !this.target) throw Error("Source identifier missing.");
    this.issue = issue;
    this.original = structuredClone(config.entities || []);
    this.repairEntity = this.original.find((row) => row.key === issue?.key);
    if (mode === "repair" && !this.repairEntity)
      throw Error("This sensor no longer exists. Reload the sources.");
    this.form = {
      source_type: config.source_type || "json",
      source_name: (config.source_name || "") + (mode === "duplicate" ? " copy" : ""),
      url: config.url || "",
      method: config.method || "GET",
      headers: Object.entries(config.headers || {}),
      body_format: config.body_format || "auto",
      payload: config.payload || "",
      verify_ssl: config.verify_ssl !== false,
      scan_interval: String(config.scan_interval ?? 5),
      max_stale_minutes: String(config.max_stale_minutes ?? ""),
      failure_mode: config.failure_mode || "unavailable",
      long_text_policy: config.long_text_policy || "truncate",
    };
    this.seq = 0;
    this.revision = 0;
    this.resetResults();
    if (mode !== "repair") this.loadStored();
    this.initial = this.snapshot();
  }

  snapshot() {
    // Include button-only changes such as removing a reading or a header.
    return JSON.stringify([this.form, this.entities()]);
  }

  get hasPendingEdits() {
    const row = this.pendingPage;
    return !this.guide && this.mode !== "repair" && (row?.configured || row?.operation || row?.flexible);
  }

  resetResults() {
    this.seq++;
    this.revision++;
    this.loading = false;
    this.discovering = false;
    this.error = this.status = this.saveError = this.filter = this.search = this.requestError = "";
    this.outdated = false;
    this.result = null;
    this.sample = null;
    this.fields = [];
    this.savedFields = new Map();
    this.extra = [];
    this.pageRows = [];
    this.jsonMode = "values";
    this.objectPath = "";
    this.aggregate = null;
    this.stateRow = null;
    this.selected = null;
    this.matches = [];
    this.pendingPage = null;
    this.picker = null;
    this.replacement = undefined;
    this.unverified = false;
    this.pageFilter = "";
    this.newList = null;
  }

  loadStored() {
    if (this.form.source_type === "scrape") {
      this.pageRows = this.original.map(known);
      return;
    }
    if (
      this.original.length === 1 &&
      this.original[0].attributes &&
      !this.original[0].operation &&
      this.original[0].value_type !== "json"
    ) {
      const row = this.original[0];
      this.aggregate = known(row);
      if (row.path !== undefined) {
        const { attributes, optional_attributes, ...state } = known(row);
        this.stateRow = { ...state, attributeName: slug(part(row.path.split("/").at(-1))) };
        this.fields.push(this.stateRow);
      }
      for (const [name, path] of Object.entries(row.attributes)) {
        this.fields.push({
          path,
          attributeName: name,
          optional: row.optional_attributes?.includes(name) || false,
          name: title(name),
          value_type: "text",
        });
      }
      const root = this.fields[0]?.path.split("/").slice(0, -1).join("/") ?? "";
      this.objectPath = root;
      const asObject = this.fields.every(
        (f) =>
          f.path.split("/").slice(0, -1).join("/") === root &&
          (f === this.stateRow || part(f.path.split("/").at(-1)) === f.attributeName),
      );
      this.jsonMode = asObject && (!this.stateRow || root) ? "object" : "aggregate";
    } else {
      for (const row of this.original) {
        if (
          row.operation ||
          row.attributes ||
          row.value_type === "json" ||
          this.fields.some((f) => f.path === row.path)
        )
          this.extra.push(known(row));
        else this.fields.push({ ...known(row), attributeName: slug(part(row.path.split("/").at(-1))) });
      }
    }
    this.fields.forEach((row) => this.savedFields.set(row.path, row));
  }

  get selectedRows() {
    return this.form.source_type === "scrape" ? this.pageRows : [...this.fields, ...this.extra];
  }

  newKey(seed) {
    const keys = new Set([...this.original, ...this.selectedRows].map((row) => row.key));
    let key = slug(seed),
      i = 2;
    while (keys.has(key)) key = slug(seed) + "_" + i++;
    return key;
  }

  get nodes() {
    const nodes = this.result?.object_nodes || [];
    return nodes.length
      ? nodes
      : this.result?.root_fields?.length
        ? [{ path: "", fields: this.result.root_fields }]
        : [];
  }

  get values() {
    const values = new Map((this.result?.values || []).map((v) => [v.path, v]));
    for (const row of [...this.savedFields.values(), ...this.fields])
      if (!values.has(row.path)) {
        values.set(row.path, {
          path: row.path,
          display_path: pathLabel(row.path),
          preview: this.result ? "Missing from sample" : "Saved path",
          stored: true,
        });
      }
    return [...values.values()];
  }

  merge(result) {
    this.result = result;
    this.outdated = false;
    if (this.mode === "repair" && !result.values.some((v) => v.path === this.replacement))
      this.replacement = undefined;
    const samples = new Map(
      [...this.nodes.flatMap((n) => n.fields), ...result.values].map((v) => [v.path, v]),
    );
    for (const row of this.fields) {
      row.sample = samples.get(row.path);
      if (this.jsonMode !== "values" && row !== this.stateRow && row.sample && !row.configured)
        row.value_type = dataType(row.sample.value_type);
    }
  }

  field(sample) {
    const old = this.savedFields.get(sample.path);
    if (old) return old;
    const leaf = part(sample.path.split("/").at(-1)) || "Value";
    const row = {
      key: this.newKey(sample.path),
      name: title(leaf),
      path: sample.path,
      sample,
      attributeName: slug(leaf),
      value_type: dataType(sample.value_type),
      optional: true,
    };
    this.savedFields.set(row.path, row);
    return row;
  }

  select(sample, checked) {
    if (checked) {
      const row = this.field(sample);
      row.sample = sample;
      if (!row.key || this.selectedRows.some((r) => r.key === row.key)) row.key = this.newKey(row.path);
      this.fields.push(row);
    } else this.remove(this.fields.find((r) => r.path === sample.path));
  }

  remove(row) {
    for (const rows of [this.fields, this.extra, this.pageRows]) {
      const index = rows.indexOf(row);
      if (index !== -1) rows.splice(index, 1);
    }
    if (row === this.stateRow) this.stateRow = null;
  }

  chooseObject(path) {
    this.jsonMode = "object";
    this.objectPath = path;
    const node = this.nodes.find((n) => n.path === path);
    this.fields = [];
    this.stateRow = null;
    for (const sample of node?.fields || [{ path: "", name: "items", value_type: "list" }]) {
      const row = this.field(sample);
      row.attributeName = sample.name || "items";
      row.sample = sample;
      this.fields.push(row);
    }
  }

  entities() {
    if (this.form.source_type === "scrape") return this.pageRows.map(asEntity);
    const result = this.extra.map(asEntity);
    if (this.jsonMode === "values") {
      return [...this.fields.map(asEntity), ...result];
    }
    if (!this.fields.length) return result;
    const name = this.aggregate?.name ?? this.form.source_name;
    const base = this.stateRow || {
      value_type: "text",
      long_text_policy: this.aggregate?.long_text_policy,
    };
    const row = { ...base, key: this.aggregate?.key || this.newKey(name), name };
    const attributes = this.fields.filter((f) => f !== this.stateRow);
    row.attributes = Object.fromEntries(attributes.map((f) => [f.attributeName.trim(), f.path]));
    row.optional_attributes = attributes.filter((f) => f.optional).map((f) => f.attributeName.trim());
    return [asEntity(row), ...result];
  }

  legacyTemperature(row) {
    return (
      this.target &&
      row.device_class === "temperature" &&
      !row.unit &&
      this.original.some((old) => old.key === row.key && old.device_class === "temperature" && !old.unit)
    );
  }

  alreadyAdded(location, preview) {
    if (!this.append) return false;
    const existing = this.original.filter((item) => sameLocation(item, location));
    if (!existing.length) return false;
    const numbers = numbersIn(preview);
    return numbers.length < 2 || numbers.every((_, i) => existing.some((item) => occurrence(item) === i));
  }

  validationError() {
    if (this.jsonMode !== "values") {
      const names = this.fields.filter((f) => f !== this.stateRow).map((f) => f.attributeName.trim());
      if (names.length > 250) return "Choose at most 250 attributes.";
      if (names.some((k) => !k) || new Set(names).size !== names.length)
        return "Each attribute needs a different, non-empty name.";
    }
    for (const row of this.selectedRows) {
      // Attributes are copied as-is. Only the state has conversion controls.
      if (this.jsonMode !== "values" && row !== this.stateRow && this.fields.includes(row)) continue;
      if (this.append && this.original.some((item) => sameReading(item, row)))
        return row.name + " is already added. Choose Number and a different number under Reading options.";
      if (!this.guide?.example && needsFormat(row) && !this.original.some((old) => old.key === row.key))
        return row.name + " · Choose how this website displays larger numbers.";
    }
    const entities = this.entities();
    if (entities.length + (this.append ? this.original.length : 0) > 100)
      return "Choose at most 100 sensors per source.";
    if (entities.some((e) => !e.name)) return "Give each sensor a name.";
    if (new Set(entities.map((e) => e.key)).size !== entities.length)
      return "Each sensor needs a unique key.";
    for (const e of entities) {
      if (this.form.source_type === "scrape" && !e.selector?.trim())
        return "Enter a selector for each page reading.";
      if (
        e.expected_match_count != null &&
        (!Number.isSafeInteger(e.expected_match_count) || e.expected_match_count <= e.index)
      )
        return "Expected matches must be a whole number greater than the match index.";
      if (e.device_class === "temperature" && !["°C", "°F", "K"].includes(e.unit)) {
        if (!this.legacyTemperature(e)) return e.name + " · Choose °C, °F or K for temperature.";
      }
      if (e.selector && (!Number.isInteger(e.index) || e.index < 0))
        return "Choose a non-negative match index.";
    }
    return "";
  }

  message() {
    if (this.mode === "repair") {
      const msg = {
        type: "web_data_assistant/repair_entity",
        entry_id: this.target,
        entity_key: this.issue.key,
      };
      if (this.baseRevision) msg.base_revision = this.baseRevision;
      if (this.form.source_type === "json") msg.path = this.replacement;
      else {
        const { selector, index, expected_match_count } = this.pendingPage;
        Object.assign(msg, { selector, index });
        if (expected_match_count) msg.expected_match_count = expected_match_count;
      }
      return msg;
    }
    const editing = this.mode === "edit";
    const form = this.form;
    const msg = {
      type: editing ? "web_data_assistant/update_source" : "web_data_assistant/create_source",
      source_name: form.source_name.trim(),
      source_type: form.source_type,
      ...request(form),
      scan_interval: Number(form.scan_interval),
      failure_mode: form.failure_mode,
      long_text_policy: form.long_text_policy,
      entities: this.append ? [...this.original, ...this.entities()] : this.entities(),
    };
    if (form.failure_mode !== "unavailable" && form.max_stale_minutes)
      msg.max_stale_minutes = Number(form.max_stale_minutes);
    if (editing) {
      msg.entry_id = this.target;
      if (this.baseRevision) msg.base_revision = this.baseRevision;
      if (this.unverified) msg.save_unverified = true;
    }
    return msg;
  }
}
