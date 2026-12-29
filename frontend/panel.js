import { LitElement, html, nothing } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { styles } from "./styles.js";
import { Draft } from "./draft.js";
import { request } from "./request.js";
import { behaviour, check, error, requestView, status } from "./controls.js";
import { sources } from "./sources.js";
import { jsonView } from "./json.js";
import { pageView } from "./page.js";
import { preview } from "./preview.js";
import { Setup } from "./setup.js";
import { guide } from "./guide.js";

const domain = "web_data_assistant/";
const titles = {
  edit: "Edit source",
  duplicate: "Duplicate source",
  create: "Add source",
  repair: "Fix reading",
  import: "Import source",
};
const actions = {
  edit: "Save changes",
  duplicate: "Create copy",
  create: "Create in Home Assistant",
  repair: "Apply repair",
  import: "Create in Home Assistant",
};

class WebDataAssistantPanel extends LitElement {
  static styles = styles;
  static properties = { narrow: { type: Boolean, reflect: true } };
  items = [];
  draft = null;
  generation = 0;
  recipeRevision = 0;
  warnBeforeLeaving = (event) => {
    if (this.dirty) event.preventDefault();
  };
  // HA handles sidebar links inside the page, without firing beforeunload.
  // Leave new-tab clicks, non-navigation controls and other panels alone.
  warnBeforeSidebar = (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const path = event.composedPath();
    if (!path.some((node) => node.localName === "ha-sidebar")) return;
    const link = path.find((node) => node.localName === "a");
    if (link?.href && link.target !== "_blank" && !this.canLeave()) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  get dirty() {
    const d = this.draft;
    return d && !d.guide?.example && (d.dirty || (!d.guide && d.snapshot() !== d.initial));
  }
  canLeave() {
    return !this.dirty || confirm("Discard your unsaved changes?");
  }
  leave() {
    if (this.canLeave()) this.transition(null);
  }
  begin(step = 0) {
    this.transition("create");
    this.draft.guide = new Setup(this, this.draft, step);
  }
  showProblem() {
    this.updateComplete.then(() => {
      const notice = this.renderRoot.querySelector('[role="alert"]');
      if (!notice) return;
      notice.tabIndex = -1;
      notice.focus({ preventScroll: true });
      notice.scrollIntoView({ block: "center" });
    });
  }
  listRequest = 0;
  get hass() {
    return this._hass;
  }
  set hass(value) {
    const first = !this._hass;
    this._hass = value;
    if (this.isConnected && first) this.loadSources();
    // HA delivers a new state map when entities change. The editor has its
    // own draft and should not render for unrelated changes elsewhere in HA.
    if (!this.draft) this.requestUpdate();
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("beforeunload", this.warnBeforeLeaving);
    window.addEventListener("click", this.warnBeforeSidebar, true);
    if (this.hass) this.loadSources();
    this.timer = setInterval(() => {
      if (!this.draft && !this.busy && !this.loadingList && !document.hidden) this.loadSources();
    }, 15000);
  }
  disconnectedCallback() {
    window.removeEventListener("beforeunload", this.warnBeforeLeaving);
    window.removeEventListener("click", this.warnBeforeSidebar, true);
    clearInterval(this.timer);
    this.generation++;
    this.listRequest++;
    this.busy = null;
    this.draft = null;
    this.share(null);
    super.disconnectedCallback();
  }

  async loadSources() {
    if (!this.hass || this.draft) return;
    const id = ++this.listRequest;
    this.loadingList = true;
    this.requestUpdate();
    try {
      const data = await this.hass.callWS({ type: domain + "list_sources" });
      if (id === this.listRequest) {
        this.items = data.sources;
        this.listError = "";
        if (this.focusCompletion) {
          this.focusCompletion = false;
          this.requestUpdate();
          this.top();
        }
      }
    } catch (e) {
      if (id === this.listRequest) this.listError = e.message || "Unable to load sources.";
    } finally {
      if (id === this.listRequest) {
        this.loadingList = false;
        this.requestUpdate();
      }
    }
  }

  top() {
    this.updateComplete.then(() => {
      this.scrollTop = 0;
      const title =
        this.renderRoot.querySelector(".guide h2, .completion h2") ||
        this.renderRoot.querySelector("h1");
      title?.focus({ preventScroll: true });
      this.scrollIntoView({ block: "start" });
    });
  }

  transition(mode, config, issue) {
    const next = mode ? new Draft(mode, config, issue) : null;
    this.generation++;
    this.draft = next;
    this.created = null;
    this.focusCompletion = false;
    this.menu = null;
    this.listRequest++;
    this.loadingList = false;
    this.share(null);
    this.message = this.actionError = this.listError = "";
    this.deleting = this.busy = null;
    this.requestUpdate();
    this.top();
    if (mode === "repair" && next.form.source_type === "json") this.loadJSON(next);
    if (!mode) this.loadSources();
  }

  async open(source, mode, issue) {
    if (this.busy) return;
    const token = ++this.generation;
    this.busy = "open";
    this.actionError = "";
    this.requestUpdate();
    try {
      const config = await this.hass.callWS({ type: domain + "get_source", entry_id: source.entry_id });
      if (token !== this.generation) return;
      if (config.entry_id !== source.entry_id) throw Error("Source changed. Reload the list.");
      if (mode === "append") {
        this.transition("edit", config);
        const d = this.draft;
        d.resetResults();
        d.append = true;
        d.guide = new Setup(this, d, 1);
      } else this.transition(mode, config, issue);
    } catch (e) {
      if (token === this.generation) {
        this.busy = null;
        this.actionError = e.message || "Could not open the saved source.";
        this.requestUpdate();
      }
    }
  }

  async action(name, source, done) {
    if (this.busy) return;
    const token = ++this.generation;
    this.listRequest++;
    this.loadingList = false;
    this.busy = name === "refresh_source" ? source.entry_id : name;
    this.message = this.actionError = "";
    this.requestUpdate();
    try {
      const result = await this.hass.callWS({ type: domain + name, entry_id: source.entry_id });
      if (token === this.generation) done(result);
    } catch (e) {
      if (token === this.generation) this.actionError = e.message || "Action failed. Try again.";
    } finally {
      if (token === this.generation) {
        this.busy = null;
        this.requestUpdate();
      }
    }
  }

  refresh(source) {
    this.action("refresh_source", source, (data) => {
      this.items = this.items.map((item) => (item.entry_id === source.entry_id ? data : item));
    });
  }
  removeSource(source) {
    this.action("delete_source", source, () => {
      this.items = this.items.filter((item) => item.entry_id !== source.entry_id);
      this.deleting = null;
      this.message = "Deleted " + source.title + ".";
    });
  }
  share(mode) {
    this.recipeRevision++;
    this.sharing = mode;
    this.recipe = this.shareError = "";
    this.requestUpdate();
  }
  exportSource(source) {
    this.action("export_source", source, (recipe) => {
      this.share("export");
      this.recipe = JSON.stringify(recipe, null, 2);
      this.top();
    });
  }
  download() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([this.recipe], { type: "application/json" }));
    a.download = "web-data-source.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async readFile(file) {
    if (!file || this.sharing !== "import") return;
    const revision = ++this.recipeRevision;
    this.recipe = this.shareError = "";
    this.requestUpdate();
    try {
      if (file.size > 2_000_000) throw Error("Choose a recipe smaller than 2 MB.");
      const contents = await file.text();
      if (revision !== this.recipeRevision) return;
      this.recipe = contents;
    } catch (e) {
      if (revision !== this.recipeRevision) return;
      this.shareError = e.message;
    }
    this.requestUpdate();
  }
  async importSource() {
    if (this.busy || this.sharing !== "import") return;
    const revision = this.recipeRevision;
    this.busy = "import";
    this.requestUpdate();
    const id = ++this.generation;
    try {
      if (this.recipe.length > 2_000_000) throw Error("Choose a recipe smaller than 2 MB.");
      const recipe = JSON.parse(this.recipe);
      const config = await this.hass.callWS({ type: domain + "import_source", recipe });
      if (revision === this.recipeRevision && id === this.generation) this.transition("import", config);
    } catch (e) {
      if (revision !== this.recipeRevision || id !== this.generation) return;
      this.shareError = e instanceof SyntaxError ? "Paste valid recipe JSON." : e.message;
    } finally {
      if (id === this.generation) this.busy = null;
      this.requestUpdate();
    }
  }

  touch() {
    if (this.draft) {
      this.draft.saveError = "";
      this.draft.sample = null;
      this.draft.revision = (this.draft.revision || 0) + 1;
    }
    this.requestUpdate();
  }
  requestChanged(d) {
    if (d.guide) {
      d.guide.changed = true;
      d.guide.missing = false;
    }
    d.seq++;
    d.loading = false;
    d.error = d.status = d.requestError = "";
    d.outdated = !!(d.result || d.matches.length || d.pendingPage || d.pageRows.some((r) => r.sample));
    this.touch();
  }
  async loadJSON(d) {
    if (d.loading) return;
    const id = ++d.seq;
    d.loading = true;
    d.error = d.status = "";
    this.touch();
    try {
      const result = await this.hass.callWS({ type: domain + "preview_json", ...request(d.form) });
      if (this.draft !== d || id !== d.seq) return;
      d.merge(result);
      d.status =
        result.truncated && result.values.length === 250
          ? "Loaded the source. Showing the first 250 selectable JSON values."
          : "Loaded " + result.values.length + " selectable JSON values.";
    } catch (e) {
      if (id === d.seq) {
        d.error = e.message || "Unable to load JSON. Check your connection.";
      }
    } finally {
      if (id === d.seq) {
        d.loading = false;
        this.requestUpdate();
      }
    }
  }

  async test(d) {
    if (d.testing || d.saving) return;
    const revision = d.revision;
    d.testing = true;
    d.sample = null;
    d.saveError = "";
    this.requestUpdate();
    try {
      const data = await this.hass.callWS({
        type: domain + "test_source",
        ...request(d.form),
        source_type: d.form.source_type,
        entities: d.entities(),
      });
      if (revision === d.revision) d.sample = data;
    } catch (e) {
      if (revision === d.revision) d.saveError = e.message || "Unable to test the readings.";
    } finally {
      d.testing = false;
      this.requestUpdate();
    }
  }

  async save(d) {
    if (this.draft !== d || d.saving || d.testing) return;
    d.saving = true;
    d.saveError = "";
    this.requestUpdate();
    try {
      const msg = d.message();
      const result = await this.hass.callWS(msg);
      if (this.draft !== d) return;
      if (d.mode === "repair" && result.source)
        this.items = this.items.map((s) => (s.entry_id === d.target ? result.source : s));
      this.transition(null);
      if (d.guide) {
        this.created = d.target || result.entry_id;
        this.focusCompletion = true;
      }
      this.message =
        (d.mode === "repair"
          ? "Repaired " + d.issue.name
          : d.mode === "edit"
            ? "Updated " + msg.source_name
            : "Created " + msg.source_name) +
        (msg.save_unverified ? " without live verification." : " successfully.");
      this.requestUpdate();
    } catch (e) {
      d.saveError = e.message || "Unable to save. Check the source settings.";
      this.requestUpdate();
      await this.updateComplete;
      this.renderRoot.querySelector(".save .error")?.scrollIntoView({ block: "nearest" });
    } finally {
      d.saving = false;
      this.requestUpdate();
    }
  }

  editor(d) {
    const repair = d.mode === "repair",
      json = d.form.source_type === "json";
    const invalid = d.validationError();
    const canSave = repair
      ? json
        ? d.replacement !== undefined
        : !!d.selected
      : d.entities().length && !invalid && d.form.url.trim() && d.form.source_name.trim();
    return html`<fieldset ?disabled=${d.saving}>
      ${requestView(this, d)}
      ${json ? html`${error(d.error)}${status(d.status)}${jsonView(this, d)}` : pageView(this, d)}
      ${repair ? nothing : html`${behaviour(this, d)}${preview(d)}`}
      <section class="card save stack">
        ${
          d.mode === "edit"
            ? html`
                ${check("Save now and reconnect later", d.unverified, (v) => {
                  d.unverified = v;
                  this.touch();
                })}
                ${d.unverified ? html`<p class="notice warning">Home Assistant will check the configuration and try to load it. Unreachable or invalid readings may be unavailable.</p>` : nothing}
              `
            : nothing
        }
        ${d.sample ? status(Object.keys(d.sample.errors).length ? "Check the highlighted readings above." : "Readings verified. See the samples above.") : nothing}
        ${error(d.saveError || invalid)}
        <div class="savebar">
          <button @click=${() => this.leave()}>
            ${d.mode === "edit" ? "Cancel edit" : repair ? "Cancel repair" : "Cancel"}
          </button>
          ${repair ? nothing : html`<button ?disabled=${!canSave || d.testing || d.loading} @click=${() => this.test(d)}>${d.testing ? "Testing…" : "Test readings"}</button>`}
          <button
            class="primary"
            ?disabled=${!canSave || d.saving || d.testing || d.loading}
            @click=${() => this.save(d)}
          >
            ${d.saving ? (d.mode === "create" ? "Creating…" : "Saving…") : actions[d.mode]}
          </button>
        </div>
      </section>
    </fieldset>`;
  }

  render() {
    const d = this.draft;
    return html`<main
      class=${d?.guide ? "edit guided" : d ? "edit" : "list"}
      @input=${(e) => {
        if (d && e.target.type !== "search") d.dirty = true;
      }}
    >
      <header class="bar">
        <div class="brand">
          <ha-menu-button .hass=${this.hass} .narrow=${this.narrow}></ha-menu-button>
          <h1 tabindex="-1">
            ${d?.guide ? "Add a web sensor" : d ? titles[d.mode] : "Web Data Assistant"}
          </h1>
        </div>
        ${d ? html`<button ?disabled=${d.saving} @click=${() => this.leave()}>← Sources</button>` : nothing}
      </header>
      ${d ? keyed(d, d.guide ? guide(this, d) : this.editor(d)) : sources(this)}
    </main>`;
  }
}
customElements.define("web-data-assistant-panel", WebDataAssistantPanel);
