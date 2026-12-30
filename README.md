# Web Data Assistant

Track a price, the outdoor temperature or whether a shop is open. Copy the value you can see on a website or choose readings from a service. Home Assistant checks for changes and updates your sensors. Readings from the same source share one request.

## Install and get started

Web Data Assistant 0.8.0 targets Home Assistant 2026.9 or later.

1. For a tagged release, add [this repository](https://github.com/conorod1992/Web-Data-Assistant) to HACS as a custom integration repository and download Web Data Assistant. To test a branch manually, copy its entire `custom_components/web_data_assistant` folder into your Home Assistant `config/custom_components` directory. The compiled panel is included.
2. Restart Home Assistant. As an administrator, go to **Settings → Devices & services → Add integration → Web Data Assistant**.
3. This opens standard HA setup and registers **Web Data Assistant** in the sidebar. Select **open the guided setup** for the walkthrough. To continue in Settings, give the website or service a name, choose where the reading appears and paste its address. Tick the connection settings box only if the service requires extra details.
4. In the sidebar panel, choose **Try an example** to practise with a temperature, price, opening status, weather report or electricity price. The examples use built-in data. They never contact a website or create a sensor.

Already using the integration? Your saved sources stay in place. After restarting Home Assistant, reload an open dashboard tab to pick up the new panel. Select **Edit** to see a source's settings even when the website is offline. **Add a web sensor → Full editor** takes you straight to the complete set of controls.

## Create your first sensor

Select **Add a web sensor**. Start with **On a website** if you normally visit a page to see the reading. Choose **In a data link** if a provider gave you a link to a list of readings. They may call this an API or JSON feed. **Import a setup** opens a file someone shared with you.

<p>
  <img src="docs/guide-start.png" width="285" alt="The three starting choices in the Home Assistant sidebar panel">
  <img src="docs/guide-price.png" width="285" alt="Home Assistant suggests Price and GBP for a £12.99 reading and shows the converted value">
</p>

1. **Find the reading.** Paste the address. For a website, also copy the value as it looks today, for example `14.6 °C`, and choose **Find this value**. For a data link, choose **Show readings**.
2. **Choose what to track.** Check the text around each website match. For a data link, tick one or more readings. Each becomes a sensor. Use **Follow an item by name** for a location that can move within a list.
3. **Name your sensor.** Check the suggested name, unit and preview. Use **Reading options** to change how Home Assistant interprets the value. Choose **Check readings** to test a fresh response.
4. **Review and create.** Confirm the reading and update interval. Open **Change update settings** to rename the source or decide what happens when it goes offline. Select **Create sensor** or **Create sensors**.

After saving, open the sensor to check it in Home Assistant, choose **Add another reading** to reuse the same connection, or select **Done**. Back keeps your selections within the guide. Changing the link or starting a new search can replace them, so the guide asks first. You can also select **Add reading** on any saved source. A broken reading can stay in place while you add or fix another one. Changing the address or connection details checks all readings again.

If Home Assistant suspends a hidden tab while you copy a value, select **Continue setup** when you return. The draft stays in memory in that tab for the same signed-in connection. Browser Back and sidebar navigation ask before discarding changes. Reloading or closing the tab clears the draft. The panel never puts your unfinished request in browser storage or history.

For more control, open **More ways to set up** in the first two steps. The full editor keeps the connection and chosen readings. It offers the original data tree, grouped readings, calculations and custom matching rules. Use **Test readings** before **Create in Home Assistant**.

## JSON and API readings

In the full editor, **Show readings** retrieves a sample through Home Assistant. Browse the tree or search for a path or value. Changing the search keeps your selections. Reloading a sample preserves edited names, units, types and saved paths.

| Mode | Result |
| --- | --- |
| Create a sensor for each value | One entity per selected reading. Each can have its own value type, unit and statistics settings. |
| Group readings on one sensor | Choose a reading for the state or use `Loaded`. Give the other fields attribute names. |
| Keep a complete group of data | Select the root or a nested object. Each direct field becomes an attribute. Nested objects and arrays stay structured. You can choose a scalar field for the state. |

**Optional if missing** lets an absent field drop out of the attributes. For example, a weather service can omit `rain` on dry days without interrupting the temperature. New attributes default to optional. Existing required fields stay required until you change them. A missing path is an error for that reading. A field that is present with the value `null` means the service has no reading yet. Home Assistant shows **Unknown** until a value arrives. You can edit the source or add more readings in the meantime. A null value never triggers a repair or brings back an older measurement.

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

In the guide, open **Follow an item by name** and choose **Stations**. Identify the items by **Name**, pick **Dublin** and tick **Temperature**. Choose a stable field such as a city or station ID. The guide offers unique, complete identifiers from the sample. Home Assistant verifies that exactly one item matches in the full response.

In the full editor, open **Pick list items by content or calculate a result** and choose `/stations`. Set **List operation** to **Exactly one**. Enable **Filter by content**, enter `/name` for **Where field**, `Dublin` for **Equals** and `/temperature` for **Return field**. Choose **Number** and set the unit to `°C`. Test the reading. The native result is `14.6`, even when Dublin moves to the first row.

Filters use exact, case-sensitive equality on a scalar. An item without the filter field is skipped. **Exactly one** reports zero or multiple matches. **First** and **Last** use response order. **Count** returns zero for an empty selection. **Minimum**, **Maximum**, **Sum** and **Average** require numeric readings. A missing or invalid required operand causes a visible extraction error. If a number is explicitly `null`, the result stays **Unknown** so a partial sum cannot be mistaken for the total.

## Web page readings

For most pages the guide finds the reading automatically. It joins split numbers such as `14` and `.6 °C` or `£1`, `,049` and `.99` across inline tags and shows visible matches first. **Hidden on the page** marks content inside `hidden` or inline `display: none` and `visibility: hidden`. You can still select those readings. When you select a hidden result and switch to a list calculation, **Include hidden matches** starts checked. Upgrading from 0.7.0 keeps hidden matches in existing list readings. If a visible-only list has matches but they are all hidden, the reading reports this instead of counting zero. Text inside hidden child elements is excluded. It cannot evaluate external stylesheets. To fine-tune the match, open **Full editor → Web page**.

1. Select **Open page** to inspect the site in another tab. Paste the current text, such as `14.6 °C`, and select **Find matches**. Search accepts tabs, repeated spaces, decimals split across markup and either `14.6°C` or `14.6 °C`. Your reading keeps its punctuation, including the space after a comma in `Dec 29, 2026`.
2. If several elements match, choose by context. Matches are buttons you can reach with Tab and activate with Enter or Space.
3. Name the reading, check its type and unit, then choose **Add sensor**. Saving also includes a named selection if you skipped this button. To leave it out, choose **Discard selected reading**. Repeat for other readings from this page. HA fetches and parses the page once per polling cycle.
4. Choose how to handle changes in a list. For a top headline, choose a selector covering the headlines and select **First**. **Strict** detects a changed number of matches. **Flexible** keeps a fixed index. See the [selector guide](docs/selector-options.md) for examples and custom CSS.

The setup text helps find the element. Later polls use the stored selector, so the text can change.

**Look for hidden data** looks for JSON and JSON-LD script blocks, links, input values, images, dates and metadata in the returned HTML. Select **Use an embedded list** to filter a JSON array inside a script. To read a particular attribute such as `data-price`, enter it with a custom selector under **Change how this value is found** and test the result.

The integration never executes site scripts. If the browser downloads the reading only after the page loads, use the underlying API when available. Sites that require interactive login or browser challenges may not work.

## Value types and statistics

| Value type | What HA receives |
| --- | --- |
| Text | The extracted text, with a choice of how to handle long states. |
| Number | A validated number from a JSON number, numeric string or page text. To turn text into a number, select **Reading options → Value type → Number**. In the full editor, entering a unit also switches text to Number. |
| True / false text | A normal sensor whose state is `true` or `false`. |
| On/off (binary sensor) | A native `binary_sensor` with an optional type such as Door or Motion. |
| Date | A native date such as `2026-12-29`. For `03/04/2026`, choose **Day first** or **Month first**. |
| Date and time | An ISO timestamp or a Unix time. Automatic detects 10-digit seconds and 13-digit milliseconds. For other lengths, select the time format explicitly. |

Boolean readings accept `1/0`, `true/false`, `yes/no`, `on/off`, `open/closed` and `active/inactive`. Under **Reading options**, add other phrases for each state, one per line. For example, use `Open now` for on and `Back later` for off. Exact matching is the default. Choose **Starts with a whole word** for labels like `Closed · Opens 9am` or **Contains whole words** for a status inside a sentence. For phrases like `Closed on Mondays`, select **Use only my words** and enter `Open` for on and `Closed` for off. This prevents `on` from being interpreted as another state. Configure `Not currently open` explicitly as off if the site uses that phrase. Common unconfigured negations such as `Not fully open` and `No longer open` are treated as ambiguous. Choose **Starts with any text** only for intentional partial matches such as a code prefix. Capitalisation does not matter. Phrases matching both states or neither are reported as reading errors.

The default date setting also accepts English dates such as `29 December 2026` and `Dec 29, 2026`. Date and time accepts RSS timestamps such as `Tue, 29 Dec 2026 14:30:00 GMT`. An RSS timestamp with `-0000` represents a UTC instant. Unrecognised zone names are rejected. A time with no zone uses the Home Assistant time zone. A repeated hour defaults to the first occurrence. Under **Reading options**, choose the second occurrence or require an explicit offset instead. A skipped local time needs an offset.

For a number surrounded by words, choose **Number → Read number from** and select the value by its position. For `Was £15.50 now £12.99`, choose the second number and check the preview. Keep the website’s order in mind. The selected number must start within the first 4,096 characters. A number crossing that boundary is read in full, up to 256 characters. For `1,234 reviews`, select the first number and choose its format. **Decimal places** optionally rounds the stored result, including after calculating an average. Leave it at **Keep original precision** to preserve the value.

The guide recognises `12 kwh` as `12 kWh`, `5 kph` as `5 km/h`, and prices like `Now £12.99`, `£12.99 each`, `From £12.99`, `£12.99 inc VAT`, `US$12.99`, `129 kr` and `12,99 zł`. A reading in pence keeps its original unit by default. Choose **Convert pence to pounds** to turn `25.3 p/kWh` into `0.253 GBP/kWh`. Review the preview before saving.

**Number format** uses the same conversion during preview, validation and polling. Enter the matching source unit to remove its suffix. For prices, use the matching currency symbol or a recognised code such as `GBP`, `EUR` or `USD`. A price cannot be converted into a different currency or measurement. Minus signs and grouped digits are supported. The number shown beside the field is the native reading. HA can display it in a different unit.

| Source text | Setting | Native number |
| --- | --- | --- |
| `14.6 °C` | Automatic, unit `°C` | 14.6 |
| `£1,234.56` | Automatic, unit `GBP` | 1234.56 |
| `1.234,56 €` | Automatic, unit `EUR` | 1234.56 |
| `14.6°` | Unit `°C` if the website uses Celsius | 14.6 |
| `GBP 12.99` | Unit `GBP` | 12.99 |
| `€0.25/kWh` | Unit `EUR/kWh` | 0.25 |
| `₹1,23,456` | Unit `INR` | 123456 |
| `1,234` | Decimal point | 1234 |
| `1,234` | Decimal comma | 1.234 |

Check the suggested number format before saving. For example, after `9.87 kWh` the panel reads `12.345 kWh` as 12.345. For `£999` it suggests a decimal point so a later `£1,049` becomes 1049. When a new reading contains a whole number as text, the panel asks which example matches the website if it cannot tell. For `$999` or `950 kWh`, choose `1,234.56` if the next value could be `1,049` for one thousand and forty-nine. Confirmed and learned formats survive restarts. Automatic leaves ambiguous text such as `1,234` unresolved without a reliable convention. Native JSON numbers are unambiguous.

New numeric readings labelled as a price or tariff, and readings with a recognised currency or rate such as `EUR/kWh`, use **Measurement** so Home Assistant can keep long-term statistics. Existing settings stay in place. To enable statistics on an older price sensor, choose **Edit**, set its value type to **Number** and select **Measurement** under **History and statistics**.

The panel suggests HA device and state classes for recognised readings. Select **None** to opt out. Temperature needs `°C`, `°F` or `K`. Use **Measurement** for a current reading, **Total** for an accumulated quantity that can rise or fall, or **Total increasing** for an appropriate monotonically increasing meter. Choose only a combination that matches the source. HA controls statistics and unit conversion.

HA states have a 255-character limit. The default truncates longer text and keeps the original in `full_value` with `state_truncated` set. You can show `Loaded` with the complete value as an attribute, or mark the entity unavailable. Each text sensor can override the source default.

## Requests, dates and credentials

- In the guide, open **Connection options → Access keys and request settings**. In the full editor use **Advanced request settings**. Choose GET or POST, add headers individually or apply a raw JSON object, and keep certificate verification enabled for normal use.
- POST detects valid JSON objects and arrays automatically. Choose JSON, form-encoded text, plain text or custom Content-Type explicitly when needed. A configured Content-Type header takes precedence. Enter form bodies already encoded, for example `town=Dublin&day=1`.
- **Paste cURL or use today’s date** accepts a single literal HTTP(S) request. The importer understands quotes, line continuations, `-X`, `-H`, `-A`, `--url`, `-d`, `--data`, `--data-raw`, `--data-binary` and `--json`. It fills the form locally. It never runs a shell or reads files. Check the URL, headers and body before use.
- Insert `{today}` in a URL path or query for HA’s local date, or combine `{yyyy}`, `{mm}` and `{dd}`. For example, `https://example.org/prices?day={today}` changes at the first request after local midnight. Other expressions are not evaluated.
- GET redirects to another site or port retain only `Accept`, `Accept-Language` and `User-Agent` from your headers. Use the final HTTPS address for signed-in requests. Same-host HTTP to HTTPS upgrades on standard ports preserve authentication. Redirects that downgrade HTTPS, introduce credentials or forward a POST body to another origin are blocked. The error shows only the destination origin when available. If a redirected site rejects a request after private details were removed, verify the new address with the provider before entering it directly.
- Requests time out after 20 seconds. Responses are limited to 2,000,000 bytes. HA honours byte-order marks, HTTP encodings and HTML character-set declarations. Polling intervals range from 1 to 1,440 minutes.
- **Use read-only endpoints.** Loading, testing, saving, reloading and polling can each send real requests, including POST. Saving without verification still lets HA try the source during reload.

If a request fails during setup in HA Settings, your connection details remain in the open form for correction. Clear a header before retrying to remove it.

Only HA administrators can use the panel and its WebSocket commands. Source cards and diagnostics show the URL origin only. Stored connection details are available to administrators opening Edit, Duplicate or Repair. Treat HA configuration files and backups as sensitive. Selected readings and attributes can appear in HA states, history and automations. Avoid selecting credentials as readings.

### Share a setup

**Export** opens a review of a versioned JSON recipe. It includes names, extraction rules, filters, method, body format and polling preferences. It omits the entire URL, headers, body, certificate override, entry ID and fetched samples. Review your own names, paths, filters, on/off phrases and custom selectors for private information before downloading or sharing.

**Import** accepts a file or text under **Paste or inspect setup text**. **Review import** opens a new draft with a blank address and certificate verification enabled. Supply your own URL, credentials and any required body. Import alone makes no request and changes no saved entry. Use **Duplicate** for a private copy on the same HA instance that retains the request settings.

## Managing and troubleshooting sources

The source list shows live HA values. Select a reading for its HA details or the status badge for the diagnostic entity. Each card shows the last successful update and estimates the next check from the most recent attempt and the update interval. HA may adjust the actual schedule. The panel checks source health every 15 seconds while the list is visible. **Refresh now** and **Try now** wait for a new poll. **More actions (•••)** contains **Duplicate**, **Export** and **Delete**. Open **Technical details** for the original error.

| Symptom | What to do |
| --- | --- |
| HTTP 401 | Open **Edit** and replace the expired or missing key or credentials. |
| HTTP 403 | Check access permissions. The site may block requests from Home Assistant. |
| HTTP 404 | Check whether the endpoint or page moved. Update the URL in **Edit**. |
| One broken path or selector | Use **Fix reading** to choose and verify its replacement. Other broken readings will not block that repair. |
| Missing attribute, list or embedded reading | Use **Edit** to update or remove the saved path, mark an attribute optional, or change the list rule. |
| Source cannot be verified yet | In **Edit**, enable **Save now and reconnect later**. HA still checks the structure, request settings, selectors and sensor metadata. Check the card after reloading. |

The panel uses the source name from Home Assistant. If another tab changes that source while you edit, reopen it to see the latest settings. Older temperature readings without units can stay in place during unrelated edits. Add the correct unit to enable temperature conversion.

New sources, copies, imports and normal edits are verified against a fresh response. A failed edit or repair reload restores the saved settings and reports the failure near Save. Retaining a sensor key on the same HA platform preserves its unique ID. Moving between a sensor and a binary sensor changes the HA domain. Removing a reading cleans up its registry entry after the new configuration loads. **Delete** removes the entire source after confirmation.

### Availability, history and Repairs

Under **When an update fails**, choose what Home Assistant should show.

| Choice | What happens |
| --- | --- |
| Mark unavailable | A failed request affects the source. A failed reading affects only that sensor. |
| Keep the last value if the website is offline | Keeps readings through connection failures. A value such as `N/A` still marks just that sensor unavailable. |
| Keep the last value if the website or reading fails | Also keeps the last good value through a missing path, changed page or invalid reading. Check the time shown beside it before relying on it. |

Retention uses the original native value, unit and last successful time, including across offline restarts. Clearing the maximum age in the panel or **Configure** removes the expiry. A configured limit is enforced at the deadline. After upgrading, an old display-only reading in a different unit stays unavailable until a successful fetch.

Each retained reading has its own age. Successful updates to other readings cannot extend it. HA hides extra attributes on unavailable entities. Each source therefore has a **Source status** diagnostic sensor with states `ok`, `source_error` and `extraction_error`. Its error attributes and the panel remain available for troubleshooting. HA Repairs warns when the same reading fails two checks in a row or the source fails three consecutive times. The panel shows the first failure immediately. Warnings clear on recovery.

When a site responds with HTTP 429, the source waits before checking again. Each consecutive refusal doubles the polling delay up to a day. A `Retry-After` can extend the wait up to one day. The integration also recognises Unix reset times in seconds or milliseconds from 2000 through 2099. Expired timestamps add no extra delay beyond normal backoff. A longer polling interval you set still applies. A day-long pause raises a Repairs warning. The card shows the next check. Use **Try again now** once 30 seconds have passed since the last refusal. A successful response restores the normal schedule.

GET polls can reuse `ETag` and `Last-Modified`. A valid `304 Not Modified` counts as successful contact. Validators reset on a new dated URL or restart. The latest success time is tracked outside ordinary live state attributes, so unchanged polls do not trigger plain state-change automations or add timestamp-only history. During retention, `source_available` is false and `last_successful_update` identifies the retained sample.

## Development

See [build, test and release instructions](docs/development.md) and the [selector guide](docs/selector-options.md).
