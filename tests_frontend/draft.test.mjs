import assert from "node:assert/strict";
import { test } from "node:test";
import { Draft, asEntity, setOperation } from "../frontend/draft.js";

const amount = { key: "price", name: "Price", value_type: "number", path: "/price", unit: "GBP" };
const config = {
  entry_id: "original",
  source_name: "Store",
  url: "https://example.test",
  entities: [amount],
};

test("a draft cannot accidentally take ownership of an edit or repair", () => {
  assert.throws(() => new Draft("edit"), /identifier/);
  assert.throws(() => new Draft("repair", config, { key: "removed" }), /no longer exists/);
  assert.equal(new Draft().target, null);
  const duplicate = new Draft("duplicate", config);
  assert.equal(duplicate.message().type, "web_data_assistant/create_source");
  assert.ok(!("entry_id" in duplicate.message()));
  const repair = new Draft("repair", config, { key: "price" });
  repair.replacement = "/new";
  repair.merge({ values: [{ path: "/new" }] });
  assert.equal(repair.message().path, "/new");
  repair.merge({ values: [{ path: "/other" }] });
  assert.equal(repair.replacement, undefined);
});

test("list operations drop incompatible metadata and preserve numeric scale", () => {
  const item = { ...amount, item_path: "/cost", filter_path: "/name" };
  setOperation(item, "max");
  assert.equal(asEntity(item).unit, "GBP");
  assert.equal(asEntity(item).filter_value, "");
  Object.assign(item, { number_index: 1, decimals: 2, pence: true, number_format: "decimal_dot" });
  setOperation(item, "count");
  assert.deepEqual(asEntity(item), {
    key: "price",
    name: "Price",
    path: "/price",
    operation: "count",
    filter_path: "/name",
    filter_value: "",
    value_type: "number",
  });
  const door = { value_type: "binary", device_class: "door" };
  setOperation(door, "sum");
  assert.equal(door.value_type, "number");
  assert.equal(door.device_class, "auto");
});

test("reselecting a stored attribute handles missing keys and preserves user edits", () => {
  const draft = new Draft("edit", {
    ...config,
    entities: [
      { ...amount, attributes: { tax: "/tax", country: "/country" }, optional_attributes: ["tax"] },
    ],
  });
  const tax = { path: "/tax", value_type: "float" };
  const country = { path: "/country", value_type: "str" };
  draft.merge({ values: [tax, country] });
  const row = draft.field(tax);
  assert.equal(row.value_type, "number");
  row.configured = true;
  row.value_type = "text";
  draft.merge({ values: [tax, country] });
  assert.equal(row.value_type, "text");
  draft.select(tax, false);
  draft.select(tax, true);
  assert.ok(draft.field(tax).key);
  draft.remove(draft.stateRow);
  assert.equal(draft.stateRow, null);
  assert.deepEqual(draft.entities(), [
    {
      key: "price",
      name: "Price",
      value_type: "text",
      attributes: { tax: "/tax", country: "/country" },
      optional_attributes: ["tax"],
    },
  ]);
  assert.equal(config.entities[0].unit, "GBP");
});

test("empty stored objects and unnamed array fields have safe fallbacks", () => {
  const draft = new Draft("edit", { ...config, entities: [{ key: "x", name: "X", attributes: {} }] });
  assert.equal(draft.objectPath, "");
  assert.deepEqual(draft.entities(), []);
  draft.merge({ values: [], root_fields: [{ path: "/items", value_type: "list" }] });
  draft.chooseObject("");
  assert.deepEqual(draft.entities()[0].attributes, { items: "/items" });
});

test("attribute names and sensor limits are checked before serialization", () => {
  const draft = new Draft("edit", config);
  draft.jsonMode = "aggregate";
  draft.fields = [{ attributeName: " city " }, { attributeName: "city" }];
  assert.match(draft.validationError(), /different/);
  draft.fields[1].attributeName = " ";
  assert.match(draft.validationError(), /non-empty/);
  draft.fields = Array.from({ length: 251 }, (_, i) => ({ attributeName: String(i) }));
  assert.match(draft.validationError(), /250 attributes/);
  draft.jsonMode = "values";
  draft.fields = Array.from({ length: 101 }, (_, i) => ({ ...amount, key: String(i) }));
  assert.match(draft.validationError(), /100 sensors/);
  draft.fields.pop();
  assert.equal(draft.validationError(), "");
  draft.fields[1].key = draft.fields[0].key;
  assert.match(draft.validationError(), /unique key/);
});

test("invalid saved page selectors and indexes cannot be submitted", () => {
  const draft = new Draft("edit", {
    ...config,
    source_type: "scrape",
    entities: [{ key: "cost", name: "Cost", selector: " ", index: 0 }],
  });
  assert.match(draft.validationError(), /selector/);
  const row = draft.pageRows[0];
  row.selector = "span";
  for (const index of [-1, 0.5, "invalid"]) {
    row.index = index;
    assert.match(draft.validationError(), /match index/);
  }
  row.index = 1;
  row.expected_match_count = 1;
  assert.match(draft.validationError(), /Expected matches/);
  row.expected_match_count = 2;
  assert.equal(draft.validationError(), "");
});
