import { choose, searchPage } from "./page.js";
import { httpAddress } from "./request.js";
import { loadExample } from "./examples.js";
import { listChoices, readingLabel, suggestReading, words } from "./guidance.js";

// One instance per draft. Moving between steps never rebuilds the connection,
// selected readings or user edits. Dropping the draft invalidates pending work.
export class Setup {
  constructor(panel, draft, step) {
    this.p = panel;
    this.d = draft;
    this.step = step;
    this.lists = [];
    this.chosen = new Map();
    this.query = "";
  }

  get page() {
    return this.d.form.source_type === "scrape";
  }

  go(step) {
    this.step = step;
    this.d.error = this.d.saveError = "";
    this.d.saveCode = "";
    this.p.requestUpdate();
    this.p.top();
  }

  start(type) {
    const d = this.d;
    if (d.form.source_type !== type) {
      if (
        d.selectedRows.length &&
        !confirm("Change how to read this link? Your selected readings will be cleared.")
      )
        return;
      d.resetResults();
      d.form.source_type = type;
      this.clearResults();
    }
    this.go(1);
  }

  tryExample(example) {
    this.example = example;
    loadExample(this.d, example);
    this.go(1);
  }

  clearResults() {
    this.chosen.clear();
    this.ready = false;
    this.changed = false;
    this.missing = false;
    this.query = "";
    this.lists = [];
    this.field = this.record = this.list = null;
  }

  async connect(hidden = false) {
    const { d, p } = this;
    if (this.example || (this.ready && !this.changed && hidden === Boolean(d.discovering))) {
      this.go(2);
      return;
    }
    const url = d.form.url.trim();
    if (!httpAddress(url))
      return this.problem("Enter the full address, starting with https:// or http://.");
    if (this.page && !hidden && !d.search.trim())
      return this.problem("Enter a value you can see on the page.");
    if (d.selectedRows.length && !confirm("Search again? This replaces your selected readings.")) return;
    const search = d.search;
    d.resetResults();
    d.search = search;
    this.clearResults();
    if (!d.append) d.form.source_name = new URL(url).hostname.replace(/^www\./, "").slice(0, 100);
    const seq = d.seq + 1;
    if (this.page) await searchPage(p, d, hidden);
    else await p.loadJSON(d);
    if (p.draft !== d || seq !== d.seq) return;
    if (d.error) return p.showProblem();
    if (this.page && !d.matches.length) {
      this.missing = true;
      this.problem(
        hidden
          ? "We couldn’t find any hidden readings. Try a different page or a data link."
          : "We couldn’t find this value. Copy it again or try a shorter phrase. Some sites load readings later, after Home Assistant has read the page.",
      );
      return;
    }
    if (!this.page) {
      this.lists = listChoices(d.result);
      if (!d.result.values.length)
        return this.problem(
          "This link did not return any individual readings. Check the address or open the full editor for more options.",
        );
    }
    this.ready = true;
    this.go(2);
  }

  problem(text) {
    this.d.error = text;
    this.p.requestUpdate();
    this.p.showProblem();
  }

  pick(match) {
    const { d, p } = this;
    d.dirty = true;
    if (this.chosen.has(match)) {
      d.selected = match;
      d.pendingPage = this.chosen.get(match);
      d.pageRows = [d.pendingPage];
    } else {
      choose(p, d, match);
      const row = d.pendingPage;
      suggestReading(row);
      if (this.example) row.name = this.example.title;
      row.key = d.newKey(row.name);
      d.pageRows = [row];
      this.chosen.set(match, row);
    }
    this.go(3);
  }

  toggle(sample, on) {
    const d = this.d;
    const fresh = !d.savedFields.has(sample.path);
    d.select(sample, on);
    if (on && fresh) {
      const row = d.fields.at(-1);
      row.name = readingLabel(sample.path).title.slice(0, 150);
      suggestReading(row);
    }
    this.p.touch();
  }

  setList(list, field = list.keys[0]) {
    this.list = list;
    this.field = field;
    this.record = null;
    this.p.requestUpdate();
  }

  addField(sample) {
    const d = this.d;
    const { path } = this.list;
    const value = this.record.get(this.field).preview;
    const item_path = sample.path.slice(path.length + 1).replace(/^\d+/, "");
    const row = {
      key: d.newKey(value + item_path),
      operation: "unique",
      path,
      item_path,
      filter_path: this.field,
      filter_value: value,
      sample,
      name: (value + " " + words(readingLabel(item_path).title)).slice(0, 150),
    };
    suggestReading(row);
    d.extra.push(row);
    this.p.touch();
  }

  async review() {
    const { p, d } = this;
    if (!this.example) {
      await p.test(d);
      if (p.draft !== d || this.step !== 3) return;
      if (!d.sample || Object.keys(d.sample.errors).length) {
        p.showProblem();
        return;
      }
    }
    this.reviewSample = d.sample;
    this.go(4);
  }

  fullEditor(action) {
    const d = this.d;
    if (!d.form.source_name && httpAddress(d.form.url.trim()))
      d.form.source_name = new URL(d.form.url).hostname.replace(/^www\./, "").slice(0, 100);
    if (action === "group") {
      d.jsonMode = "aggregate";
      d.stateRow = d.fields[0];
    }
    // The full page editor treats a selected match as pending until Add sensor.
    // Once the guide has added it, keep only the completed row.
    if (d.pageRows.length) d.pendingPage = d.selected = d.picker = null;
    d.guide = null;
    this.p.requestUpdate();
    if (action === "calculate") {
      this.p.updateComplete.then(() => {
        const details = this.p.renderRoot.querySelector(".list-tools");
        details.open = true;
        details.querySelector("summary").focus();
      });
    } else this.p.top();
  }
}
