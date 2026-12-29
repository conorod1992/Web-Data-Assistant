// No demo passes through a request builder, conversion service or save command.
export const examples = [
  { title: "Outdoor temperature", site: "Dublin weather", text: "14.6 °C" },
  { title: "Product price", site: "Local shop", text: "£12.99" },
  { title: "Opening status", site: "Community library", text: "Open" },
  {
    title: "Weather readings",
    site: "Weather service",
    readings: { temperature: "14.6 °C", humidity: "78%", windSpeed: "12 km/h" },
  },
  {
    title: "Electricity price",
    site: "Electricity supplier",
    readings: { unitPrice: "€0.24", standingCharge: "€0.55" },
  },
];

export function loadExample(d, example) {
  d.form.source_name = example.site;
  d.form.url = "https://example.org/" + (example.text ? "page" : "readings");
  d.form.source_type = example.text ? "scrape" : "json";
  if (example.text) {
    d.search = example.text;
    d.matches = [{ text: example.text, context: example.title, selector: ".example", match_count: 1 }];
  } else {
    d.merge({
      values: Object.entries(example.readings).map(([field, preview]) => ({
        path: "/" + field,
        preview,
        value_type: "str",
      })),
    });
  }
}
