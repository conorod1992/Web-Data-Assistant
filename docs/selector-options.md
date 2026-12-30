# Choosing a web page selector

Choose **Add a web sensor → Full editor → Web page**. Use **Open page** to inspect the site in another tab. Enter the current reading in **Current text or value**, then choose **Find matches**. Select the match whose context identifies the right reading. The stored selector continues to work when the text changes.

## Which elements does HA read?

HA parses the original HTTP response. Text search skips scripts, styles and templates. Visible results appear first, with hidden matches labelled. It normalises whitespace and looks for the smallest matching element, including text split across tags. It stops after 50 results.

An inline fragment beginning with a dot or comma immediately followed by digits can continue a number in the preceding element. For example, `Price: £12` and `.99` become `Price: £12.99`. A space after a comma in `Dec 29, 2026` stays in place. Across neighbouring paragraphs, list items or table cells, a whole price such as `£12` can join an isolated two-digit fraction such as `.99`. Check the preview when separate fields look like parts of a price.

If a browser displays text that is absent from the returned HTML, try **Look for hidden data**. This can extract `application/json` or `application/ld+json` scripts and selected attributes such as `href`, `src`, `content`, `datetime` or `value`. Password and hidden inputs are omitted from automatic input discovery. Check the actual selected value before saving it. A link can contain private information.

For JSON arrays in script blocks, **Use an embedded list** lets you select items by content. For example, when a result has the path `/offers/0/price`, choose `/offers` for the array and `/price` for the return field. Use **Exactly one** with a filter on `/name` to follow the same offer across reordering. The script’s own selector and index still identify the block.

## Choosing a locator

The recommendation is selected automatically. Open **Change how this value is found** for up to five verified alternatives. Each targets the same element in the sample. Changing the recommendation keeps the reading name, unit and type.

| Rating | Meaning |
| --- | --- |
| Strong | A unique identifier, identifying attribute or selector inside a well-identified section. |
| Moderate | A unique class combination or a position within an identified section. Its meaning can depend on styling or layout. |
| Fragile | A broad selector or an index among several matches. Adding or reordering elements can change its meaning. |

These ratings describe one response. Even an ID can change. Selectors favour escaped IDs, identifying attributes, descriptive classes and identified ancestors. Short positional paths and bare tags provide fallbacks. Generated selectors avoid measured text, link destinations, image URLs and arbitrary data attributes. Verification uses node identity so identical sibling elements remain distinguishable. Large documents share a limited number of full-page selector searches across the results.

### When the list changes

Strict and Flexible keep the original HTML indices, including hidden elements. Direct selections continue reading their target if it becomes hidden. Hidden children are excluded from the selected text. List operations on text skip hidden targets unless you select **Include hidden matches**. A genuine empty list has a count of zero. If all matches are hidden, visible-only lists report an error so you can review the selection. Existing 0.7.0 lists keep their previous behaviour after upgrade. Explicit attribute and embedded JSON readings still use the original HTML, even inside hidden sections.

For a page containing `<ul id="news">` with links in each list item, test `#news li a`. The match index starts at zero.

| Setting | If a page grows from 10 links to 11 |
| --- | --- |
| Strict | A change in the expected count triggers a reading error. The sensor becomes unavailable unless you chose to keep the last value on reading failures. Use this when a change in layout needs review. |
| Flexible | HA reads the same zero-based index as long as that index exists. |
| First / Last | HA reads the first or last matching link. Use **First** for the latest headline if it appears at the top. |
| Exactly one | HA requires a unique match. Refine the selector if it returns multiple elements. |
| Count | HA returns 11, or zero when there are no links. |
| Minimum / Maximum / Sum / Average | HA parses the matched values as numbers and calculates the result. Select a numeric field or attribute. |

Strict checks cannot detect a reorder that leaves the count unchanged. For a permanent station or product, prefer a stable identifier or a JSON content filter.

## Test a custom selector

Enter **Custom CSS selector**, the match index and an optional HTML attribute. For example, `a.latest` with `href` returns the literal link target. An empty attribute reads the element’s text. Choose **Test selector** to fetch a sample and review its value, context and match count. Choose **Use tested selector** to apply it.

Testing leaves the applied selection intact until you accept a result. Changing the selector, index, attribute or request requires a new test. A late response cannot replace a different selection or change another source. Testing a POST source sends the configured request again.

## Edit and Repair

Existing selectors keep their saved behaviour. A legacy selector with no count check remains flexible. New panel selections with a known match count default to Strict. You can change the setting before adding a reading or while editing a saved one.

**Fix reading** replaces a single broken selector, preserves the entity key and any stored HTML attribute, and checks the replacement against a fresh response. Choose Flexible when fixing a reading if the match count is expected to change. **Edit** also handles lists and embedded readings, lets you update the stored selector directly and can save a structurally valid change while the source is offline. See [source management](../README.md#managing-and-troubleshooting-sources).
