import { LitElement, html, nothing } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { styles } from "./styles.js";
import { needsFormat } from "./metadata.js";
import { Draft } from "./draft.js";
import { request } from "./request.js";
import { behaviour, check, error, requestView, status } from "./controls.js";
import { sources } from "./sources.js";
import { jsonView } from "./json.js";
import { add, pageView } from "./page.js";
import { preview } from "./preview.js";
import { Setup } from "./setup.js";
import { guide } from "./guide.js";

const domain = "web_data_assistant/";
// HA can evict a hidden panel without unloading the document. Keep at most one
// unfinished draft per authenticated connection in this tab. The URL, headers,
// request body and samples never enter history, localStorage or sessionStorage.
const unfinished = new WeakMap();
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
    if (this.dirty || this.resume) event.preventDefault();
  };
  warnBeforeBack = (event) => {
    if (!this.dirty || location.pathname === this.route.path) return;
    if (this.canLeave()) {
      this.draft = null;
      this.requestUpdate();
      return;
    }
    // popstate fires after the browser changed the URL. Keep HA on the
    // existing route when the user declines to discard their work.
    event.stopImmediatePropagation();
    // HA may already have scheduled an unmount. If it remounts this view
    // during the route change, honour the answer without a second prompt.
    this.returning = true;
    requestAnimationFrame(() => (this.returning = false));
    history.pushState(this.route.state, "", this.route.href);
    window.dispatchEvent(new CustomEvent("location-changed"));
  };
  // HA handles sidebar links inside the page, without firing beforeunload.
  // Leave new-tab clicks, non-navigation controls and other panels alone.
  warnBeforeSidebar = (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const path = event.composedPath();
    if (!path.some((node) => node.localName === "ha-sidebar")) return;
    const link = path.find((node) => node.localName === "a");
    if (!link?.href || link.target === "_blank" || !this.dirty) return;
    if (!this.canLeave()) {
      event.preventDefault();
      event.stopPropagation();
    } else {
      this.draft = null;
      this.requestUpdate();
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
    const changed =
      !first &&
      (this._hass.connection !== value.connection ||
        this._hass.user?.id !== value.user?.id ||
        this._hass.user?.is_admin !== value.user?.is_admin);
    if (changed) unfinished.delete(this._hass.connection);
    this._hass = value;
    if (changed) {
      this.generation++;
      this.listRequest++;
      this.draft = this.resume = this.busy = this.commit = null;
      this.created = this.deleting = this.menu = null;
      this.message = this.actionError = this.listError = "";
      this.items = [];
      this.share(null);
    }
    if (this.isConnected && (first || changed)) this.activate();
    // HA delivers a new state map when entities change. The editor has its
    // own draft and should not render for unrelated changes elsewhere in HA.
    if (!this.draft) this.requestUpdate();
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("beforeunload", this.warnBeforeLeaving);
    window.addEventListener("popstate", this.warnBeforeBack, true);
    window.addEventListener("click", this.warnBeforeSidebar, true);
    if (this.hass) this.activate();
    this.timer = setInterval(() => {
      if (!this.draft && !this.busy && !this.loadingList && !document.hidden) this.loadSources();
    }, 15000);
  }
  disconnectedCallback() {
    window.removeEventListener("beforeunload", this.warnBeforeLeaving);
    window.removeEventListener("popstate", this.warnBeforeBack, true);
    window.removeEventListener("click", this.warnBeforeSidebar, true);
    clearInterval(this.timer);
    this.generation++;
    this.listRequest++;
    this.busy = null;
    // A cached HA panel can replace us synchronously in an earlier popstate
    // listener. The new path is already visible even though ours never ran.
    if (this.dirty && location.pathname !== this.route.path && !document.hidden) {
      if (this.canLeave()) this.draft = null;
      else {
        this.returning = true;
        const { state, href } = this.route;
        history.pushState(state, "", href);
        queueMicrotask(() => window.dispatchEvent(new CustomEvent("location-changed")));
      }
    }
    if (this.dirty && this.hass?.user?.id && this.hass.connection) {
      const { guide, ...data } = this.draft;
      const { p, d, ...steps } = guide || {};
      // One clone preserves references between Maps, rows and the chosen
      // match, but isolates the draft from late requests on the old panel.
      const record = structuredClone({ data, steps: guide ? steps : null });
      record.user = this.hass.user.id;
      record.returning = this.returning && !document.hidden;
      if (data.saving) record.pending = this.commit;
      unfinished.set(this.hass.connection, record);
    }
    this.resume = null;
    this.draft = null;
    this.share(null);
    super.disconnectedCallback();
  }

  async activate() {
    const { connection, user } = this.hass;
    if (user?.is_admin === false) {
      unfinished.delete(connection);
      this.listError = "An administrator account is required to manage web sensors.";
      this.requestUpdate();
      return;
    }
    const record = unfinished.get(connection);
    if (!record || record.user !== user?.id) {
      unfinished.delete(connection);
      return this.loadSources();
    }
    this.resume = record;
    if (record.returning && !record.pending) return this.restore(true);
    this.requestUpdate();
    if (record.pending) {
      const saved = await record.pending;
      if (this.resume !== record) return;
      if (saved) {
        this.restore(false);
        return;
      }
      record.pending = null;
      record.data.saveError = "Saving failed. Check the source before trying again.";
      this.requestUpdate();
    }
  }

  restore(keep) {
    const { data, steps } = this.resume;
    unfinished.delete(this.hass.connection);
    this.resume = null;
    if (!keep) return this.transition(null);
    this.rememberRoute();
    const d = (this.draft = Object.assign(Object.create(Draft.prototype), data));
    d.loading = d.testing = d.saving = false;
    if (d.picker) d.picker.busy = false;
    if (steps) d.guide = Object.assign(new Setup(this, d, steps.step), steps);
    this.requestUpdate();
    this.top();
  }

  rememberRoute() {
    this.route = { path: location.pathname, href: location.href, state: history.state };
  }

  async loadSources() {
    if (!this.hass || this.draft || this.resume) return;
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
    if (mode) this.rememberRoute();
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
      this.draft.saveCode = "";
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
    if (!d.guide) d.matches = [];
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
        ...(d.target ? { entry_id: d.target } : {}),
        source_type: d.form.source_type,
        entities: d.entities(),
      });
      if (revision === d.revision) d.sample = data;
    } catch (e) {
      if (revision === d.revision) {
        d.saveError = e.message || "Unable to test the readings.";
        d.saveCode = e.code;
      }
    } finally {
      d.testing = false;
      this.requestUpdate();
    }
  }

  async save(d) {
    if (this.draft !== d || d.saving || d.testing) return;
    if (!d.guide && d.mode !== "repair" && d.form.source_type === "scrape" && d.pendingPage) {
      add(this, d);
      const problem = d.error || d.validationError();
      if (problem) {
        d.saveError = problem;
        return;
      }
    }
    d.saving = true;
    d.saveError = "";
    this.requestUpdate();
    try {
      const msg = d.message();
      const pending = this.hass.callWS(msg);
      this.commit = pending.then(
        () => true,
        () => false,
      );
      const result = await pending;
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
      d.saveCode = e.code;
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
    const pending = !repair && !json && d.pendingPage;
    const invalid =
      pending && !pending.name.trim()
        ? "Name the selected reading or discard it before saving."
        : pending && needsFormat(pending)
          ? "Choose how the website displays larger numbers before saving."
          : d.validationError();
    const canSave = repair
      ? json
        ? d.replacement !== undefined
        : !!d.selected
      : (pending || d.entities().length) && !invalid && d.form.url.trim() && d.form.source_name.trim();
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
        ${
          pending
            ? html`<div class="notice">
                The selected reading will be added when you save.
                <button
                  @click=${() => {
                    d.selected = d.pendingPage = d.picker = null;
                    this.touch();
                  }}
                >
                  Discard selected reading
                </button>
              </div>`
            : nothing
        }
        ${error(d.saveError || invalid)}
        <div class="savebar">
          <button @click=${() => this.leave()}>
            ${d.mode === "edit" ? "Cancel edit" : repair ? "Cancel repair" : "Cancel"}
          </button>
          ${repair ? nothing : html`<button ?disabled=${!!pending || !canSave || d.testing || d.loading} @click=${() => this.test(d)}>${d.testing ? "Testing…" : "Test readings"}</button>`}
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
      ${
        this.resume
          ? html`<section class="card stack">
              <h2>${this.resume.pending ? "Finishing your save…" : "Continue where you left off?"}</h2>
              ${
                this.resume.pending
                  ? nothing
                  : html` <p>
                        Your unfinished setup is available in this tab. Reloading or closing the tab
                        clears it.
                      </p>
                      <div class="actions">
                        <button class="primary" @click=${() => this.restore(true)}>
                          Continue setup
                        </button>
                        <button @click=${() => this.restore(false)}>Discard draft</button>
                      </div>`
              }
            </section>`
          : d
            ? keyed(d, d.guide ? guide(this, d) : this.editor(d))
            : sources(this)
      }
    </main>`;
  }
}
customElements.define("web-data-assistant-panel", WebDataAssistantPanel);
