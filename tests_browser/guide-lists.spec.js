const { test, expect } = require("./fixtures");
const { setup, connect, button, field, calls } = require("./guided");

function stations(path = "/stations", name = "name", reading = "temperature") {
  const rows = [
    ["Dublin", "IE-D", "21 °C"],
    ["Cork", "IE-C", "12 °C"],
  ];
  return {
    arrays: [{ path, length: rows.length }],
    values: rows.flatMap(([label, id, value], i) => [
      { path: `${path}/${i}/${name}`, preview: label, value_type: "str", filterable: true },
      { path: `${path}/${i}/id`, preview: id, value_type: "str", filterable: true },
      { path: `${path}/${i}/${reading}`, preview: value, value_type: "str" },
    ]),
  };
}

test("follow multiple readings by name, change selection and remove without typing paths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 720 });
  const root = await setup(page, { preview_json: stations() });
  await connect(root, false);
  await root.getByText("Follow an item by name").click();
  await button(root, "Choose from Stations · 2 items").click();
  await expect(field(root, "Identify items by")).toHaveValue("/name");
  await expect(root.locator(".choices")).not.toBeVisible();
  await root.getByText("Other readings and fixed positions").click();
  await expect(root.getByText(/order changes you may/)).toBeVisible();
  await root.locator(".choices input").first().check();
  await root.locator(".choices input").first().uncheck();
  await expect(button(root, "Change list")).toHaveCount(0);
  await field(root, "Which item?").selectOption({ label: "Dublin" });
  const box = root.locator(".choose-list").getByRole("checkbox", { name: /Temperature/ });
  await box.focus();
  await box.press("Space");
  await expect(box).toBeChecked();
  await expect(root.getByText("1 selected")).toBeVisible();
  await box.uncheck();
  await expect(button(root, "Continue")).toBeDisabled();
  await box.check();
  await button(root, "Remove").click();
  await expect(box).not.toBeChecked();
  await box.check();
  await field(root, "Which item?").selectOption({ label: "Cork" });
  await expect(box).not.toBeChecked();
  await box.check();
  await expect(root.getByText("2 selected")).toBeVisible();
  await button(root, "Continue").click();
  await expect(field(root, "Sensor name").first()).toHaveValue("Dublin Temperature");
  await expect(field(root, "Sensor name").last()).toHaveValue("Cork Temperature");
  await field(root, "Sensor name").first().fill("My city");
  await button(root, "Back").click();
  await expect(box).toBeChecked();
  await button(root, "Continue").click();
  const formats = field(root, "How does the website display larger numbers?");
  await expect(button(root, "Check readings")).toBeDisabled();
  for (const picker of (await formats.all()).reverse()) await picker.selectOption("decimal_dot");
  await button(root, "Check readings").click();
  await button(root, "Create sensors").click();
  await expect(root.locator(".completion")).toBeVisible();
  const [msg] = await calls(page, "create_source");
  expect(msg.entities).toHaveLength(2);
  expect(msg.entities[0]).toMatchObject({
    name: "My city",
    path: "/stations",
    operation: "unique",
    filter_path: "/name",
    filter_value: "Dublin",
    item_path: "/temperature",
    unit: "°C",
    device_class: "temperature",
    value_type: "number",
  });
  expect(msg.entities[1]).toMatchObject({ filter_value: "Cork", key: "cork_temperature" });
  await button(root, "Add another reading").click();
  await button(root, "Show readings").click();
  await root.getByText("Follow an item by name").click();
  await button(root, "Choose from Stations · 2 items").click();
  await field(root, "Which item?").selectOption({ label: "Dublin" });
  await expect(box).toBeDisabled();
  await expect(root.locator(".choose-list").getByRole("checkbox", { name: /^Id/ })).toBeEnabled();
});

test("root list, escaped names and another identifier can be selected without a filter expression", async ({
  page,
}) => {
  const first = stations(""),
    second = stations("/a~1b", "name~0", "temp~1day");
  const root = await setup(page, {
    preview_json: {
      arrays: [...first.arrays, ...second.arrays],
      values: [...first.values, ...second.values],
    },
  });
  await connect(root, false);
  await root.getByText("Follow an item by name").click();
  await button(root, "Choose from this list · 2 items").click();
  await field(root, "Which item?").selectOption({ label: "Dublin" });
  await root
    .locator(".choose-list")
    .getByRole("checkbox", { name: /Temperature/ })
    .check();
  await button(root, "Change list").click();
  await button(root, "Choose from A/b · 2 items").click();
  await field(root, "Which item?").selectOption({ label: "Cork" });
  await field(root, "Identify items by").selectOption("/id");
  await expect(root.locator(".choose-list").getByRole("checkbox")).toHaveCount(0);
  await field(root, "Which item?").selectOption({ label: "IE-D" });
  await root
    .locator(".choose-list")
    .getByRole("checkbox", { name: /Temp\/day/ })
    .check();
  await field(root, "Identify items by").selectOption("/name~0");
  await field(root, "Which item?").selectOption({ label: "Cork" });
  await root
    .locator(".choose-list")
    .getByRole("checkbox", { name: /Temp\/day/ })
    .check();
  await button(root, "Continue").click();
  const formats = field(root, "How does the website display larger numbers?");
  await expect(button(root, "Check readings")).toBeDisabled();
  for (const picker of (await formats.all()).reverse()) await picker.selectOption("decimal_dot");
  await button(root, "Check readings").click();
  await button(root, "Create sensors").click();
  await expect(root.locator(".completion")).toBeVisible();
  const [msg] = await calls(page, "create_source");
  expect(msg.entities).toHaveLength(3);
  expect(msg.entities[0]).toMatchObject({
    path: "",
    item_path: "/temperature",
    filter_path: "/name",
    filter_value: "Dublin",
  });
  expect(msg.entities[1]).toMatchObject({
    path: "/a~1b",
    item_path: "/temp~1day",
    filter_path: "/id",
    filter_value: "IE-D",
  });
  expect(msg.entities[2]).toMatchObject({ filter_path: "/name~0", filter_value: "Cork" });
});
