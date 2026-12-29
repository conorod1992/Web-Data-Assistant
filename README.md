# Web Data Assistant

Turn JSON APIs and web pages into Home Assistant sensors. Choose values from a response, check the result, then manage your sources from the sidebar. All readings from one source share a request on each refresh.

## Install and get started

This custom integration targets Home Assistant 2026.9 or later. The 0.6.0 changes are in development.

1. For a tagged release, add [this repository](https://github.com/conorod1992/Web-Data-Assistant) to HACS as a custom integration repository and download Web Data Assistant. To test a branch manually, copy its entire `custom_components/web_data_assistant` folder into your Home Assistant `config/custom_components` directory. The compiled panel is included.
2. Restart Home Assistant. As an administrator, go to **Settings → Devices & services → Add integration → Web Data Assistant**.
3. Starting the integration opens access to **Web Data Assistant** in the sidebar. Open the panel and select **Add source**. You can also finish the standard HA setup flow for a simpler selection or a full JSON document.
4. Choose **JSON / API** or **Web page**, enter a source name and URL, then select readings. Choose **Test readings** to check them before saving. **Create in Home Assistant** validates a fresh response and adds a service device for the source.

To try the panel with an existing source, open **Edit**. Your saved settings are available even if the website is offline.

## JSON and API readings

**Load JSON** retrieves a sample through Home Assistant. Browse the tree or search for a path or value. Changing the search keeps your selections. Reloading a sample preserves edited names, units, types and saved paths.

| Mode | Result |
| --- | --- |
| Separate sensors | One entity per selected reading. Each can have its own value type, unit and statistics settings. |
| One sensor + attributes | Choose a reading for the state or use `Loaded`. Give the other fields attribute names. |
| Import object as attributes | Select the root or a nested object. Each direct field becomes an attribute. Nested objects and arrays stay structured. You can choose a scalar field for the state. |

**Optional if missing** lets an absent field drop out of the attributes. For example, a weather service can omit `rain` on dry days without interrupting the temperature. New attributes default to optional. Existing required fields stay required until you change them. A missing state or required field makes only its own entity unavailable.

HA reserves some attribute names. A field named `icon` is published as `web_icon`. If that alias is taken, another `web_` prefix prevents a collision. A regular `data` attribute keeps its name. The full-document mode in the standard setup flow uses `data` for the entire response.

The browser shows up to 250 scalar values. You can also use **Add JSON path** or **Add attribute path**. Paths use [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901). For example, `/current/temperature` selects a nested field, `/stations/0` selects the first array item, and an empty path selects the root. Escape a literal `/` in a key as `~1` and a literal `~` as `~0`. The panel supports up to 100 readings per source and 250 attributes per reading. Keep large objects out of Recorder unless you need their history.

### Follow an item when a list changes

Consider a weather API that returns these rows in a different order each day.

```json
{
  "stations": [
    {"name": "Cork", "temperature": "12.5 °C"},
    {"name": "Dublin", "temperature": "14.6 °C"}
  ]
}
```

Open **Pick list items by content or calculate a result** and choose `/stations`. Set **List operation** to **Exactly one**. Enable **Filter by content**, enter `/name` for **Where field**, `Dublin` for **Equals** and `/temperature` for **Return field**. Choose **Number** and set the unit to `°C`. Test the reading. The native result is `14.6`, even when Dublin moves to the first row.

Filters use exact, case-sensitive equality on a scalar. An item without the filter field is skipped. **Exactly one** reports zero or multiple matches. **First** and **Last** use response order. **Count** returns zero for an empty selection. **Minimum**, **Maximum**, **Sum** and **Average** require numeric readings. A missing or invalid required operand causes a visible extraction error.

## Web page readings

1. Select **Open page** to inspect the site in another tab. Paste the current text, such as `14.6 °C`, and select **Find matches**. Pasted tabs, repeated spaces and decimals split across markup are supported.
2. If several elements match, choose by context. Matches are buttons you can reach with Tab and activate with Enter or Space.
3. Name the reading, check its type and unit, then choose **Add sensor**. Repeat for other readings from this page. HA fetches and parses the page once per polling cycle.
4. Choose how to handle changes in a list. For a top headline, choose a selector covering the headlines and select **First**. **Strict** detects a changed number of matches. **Flexible** keeps a fixed index. See the [selector guide](docs/selector-options.md) for examples and custom CSS.

The setup text helps find the element. Later polls use the stored selector, so the text can change.

**Find embedded data** looks for JSON and JSON-LD script blocks, links, input values, images, dates and metadata in the returned HTML. Select **Use an embedded list** to filter a JSON array inside a script. To read a particular attribute such as `data-price`, enter it with a custom selector under **Advanced selector options** and test the result.

The integration never executes site scripts. If the browser downloads the reading only after the page loads, use the underlying API when available. Sites that require interactive login or browser challenges may not work.

## Value types and statistics

| Value type | What HA receives |
| --- | --- |
| Text | The extracted text, with a choice of how to handle long states. |
| Number | A validated number from a JSON number, numeric string or page text. Entering a unit on a text reading switches it to Number. |
| True / false text | A normal sensor whose state is `true` or `false`. |
| On/off (binary sensor) | A native `binary_sensor` with an optional type such as Door or Motion. |
| Date | A native date such as `2026-12-29`. |
| Date and time | A native timestamp. Include an offset or `Z`, for example `2026-12-29T14:30:00Z`. |

Boolean readings accept `1/0`, `true/false`, `yes/no`, `on/off`, `open/closed` and `active/inactive`. Unrecognised values become extraction errors.

**Number format** uses the same conversion during preview, validation and polling. Enter the matching source unit to remove its suffix. For prices, use the matching currency symbol or a recognised code such as `GBP`, `EUR` or `USD`. A price cannot be converted into a different currency or measurement. Minus signs and grouped digits are supported. The number shown beside the field is the native reading. HA can display it in a different unit.

| Source text | Setting | Native number |
| --- | --- | --- |
| `14.6 °C` | Automatic, unit `°C` | 14.6 |
| `£1,234.56` | Automatic, unit `GBP` | 1234.56 |
| `1.234,56 €` | Automatic, unit `EUR` | 1234.56 |
| `1,234` | Decimal point | 1234 |
| `1,234` | Decimal comma | 1.234 |

Automatic mode asks for a format when text is ambiguous, including `1,234` and `1.234`. This avoids silently scaling a value by 1,000. Native JSON numbers are already unambiguous. Invalid readings such as `N/A` make the affected entity unavailable.

The panel suggests HA device and state classes for recognised readings. Select **None** to opt out. Temperature needs `°C`, `°F` or `K`. Use **Measurement** for a current reading, **Total** for an accumulated quantity that can rise or fall, or **Total increasing** for an appropriate monotonically increasing meter. Choose only a combination that matches the source. HA controls statistics and unit conversion.

HA states have a 255-character limit. The default truncates longer text and keeps the original in `full_value` with `state_truncated` set. You can show `Loaded` with the complete value as an attribute, or mark the entity unavailable. Each text sensor can override the source default.

## Requests, dates and credentials

- Under **Advanced request settings**, choose GET or POST, add headers individually or apply a raw JSON object, and keep certificate verification enabled for normal use.
- POST detects valid JSON objects and arrays automatically. Choose JSON, form-encoded text, plain text or custom Content-Type explicitly when needed. A configured Content-Type header takes precedence. Enter form bodies already encoded, for example `town=Dublin&day=1`.
- **Paste cURL or use today’s date** accepts a single literal HTTP(S) request. The importer understands quotes, line continuations, `-X`, `-H`, `-A`, `--url`, `-d`, `--data`, `--data-raw`, `--data-binary` and `--json`. It fills the form locally. It never runs a shell or reads files. Check the URL, headers and body before use.
- Insert `{today}` in a URL path or query for HA’s local date, or combine `{yyyy}`, `{mm}` and `{dd}`. For example, `https://example.org/prices?day={today}` changes at the first request after local midnight. Other expressions are not evaluated.
- Requests time out after 20 seconds. Responses are limited to 2,000,000 bytes. HA honours byte-order marks, HTTP encodings and HTML character-set declarations. Polling intervals range from 1 to 1,440 minutes.
- **Use read-only endpoints.** Loading, testing, saving, reloading and polling can each send real requests, including POST. Saving without verification still lets HA try the source during reload.

Only HA administrators can use the panel and its WebSocket commands. Source cards and diagnostics show the URL origin only. Stored connection details are available to administrators opening Edit, Duplicate or Repair. Treat HA configuration files and backups as sensitive. Selected readings and attributes can appear in HA states, history and automations. Avoid selecting credentials as readings.

### Share a setup

**Export** opens a review of a versioned JSON recipe. It includes names, extraction rules, filters, method, body format and polling preferences. It omits the entire URL, headers, body, certificate override, entry ID and fetched samples. Review your own names, paths, filters and custom selectors for private information before downloading or sharing.

**Import** accepts a file or pasted recipe. Review opens a new draft with a blank address and certificate verification enabled. Supply your own URL, credentials and any required body. Import alone makes no request and changes no saved entry. Use **Duplicate** for a private copy on the same HA instance that retains the request settings.

## Managing and troubleshooting sources

The source list shows live HA values. Select a reading for its HA details or the status badge for the diagnostic entity. The panel checks source health every 15 seconds while the list is visible. **Refresh now** and **Try now** wait for a new poll.

| Symptom | What to do |
| --- | --- |
| HTTP 401 | Open **Edit** and replace the expired or missing key or credentials. |
| HTTP 403 | Check access permissions. The site may block requests from Home Assistant. |
| HTTP 404 | Check whether the endpoint or page moved. Update the URL in **Edit**. |
| One broken path or selector | Use **Repair** to choose and verify its replacement. Other broken readings will not block that repair. |
| Missing attribute, list or embedded reading | Use **Edit** to update or remove the saved path, mark an attribute optional, or change the list rule. |
| Source cannot be verified yet | In **Edit**, enable **Save without live verification**. HA still checks the structure, request settings, selectors and sensor metadata. Check the card after reloading. |

New sources, copies, imports and normal edits are verified against a fresh response. A failed edit or repair reload restores the saved settings and reports the failure near Save. Retaining a sensor key on the same HA platform preserves its unique ID. Moving between a sensor and a binary sensor changes the HA domain. Removing a reading cleans up its registry entry after the new configuration loads. **Delete** removes the entire source after confirmation.

### Availability, history and Repairs

If a source fails, choose **Mark unavailable** or **Keep last value**. Retention uses the original native value, unit and last successful time, including across offline restarts. Clearing the maximum age in the panel or **Configure** removes the expiry. A configured limit is enforced at the deadline. After upgrading, an old display-only reading in a different unit stays unavailable until a successful fetch.

A working source with an invalid reading leaves that reading unavailable, even with retention enabled. Other readings continue updating. HA hides extra attributes on unavailable entities. Each source therefore has a **Source status** diagnostic sensor with states `ok`, `source_error` and `extraction_error`. Its error attributes and the panel remain available for troubleshooting. HA Repairs raises a warning for a broken reading or three consecutive source failures and clears it on recovery.

GET polls can reuse `ETag` and `Last-Modified`. A valid `304 Not Modified` counts as successful contact. Validators reset on a new dated URL or restart. The latest success time is tracked outside ordinary live state attributes, so unchanged polls do not trigger plain state-change automations or add timestamp-only history. During retention, `source_available` is false and `last_successful_update` identifies the retained sample.

## Development

See [build, test and release instructions](docs/development.md) and the [selector guide](docs/selector-options.md).
