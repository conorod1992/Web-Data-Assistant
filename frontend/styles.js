import { css } from "lit";

export const styles = css`
  /* The HA custom-panel wrapper can size itself to its content. Bound our
     scroll container so sticky actions stay in the visible viewport. */
  :host(web-data-assistant-panel) {
    max-height: 100dvh;
  }
  :host {
    display: block;
    height: 100%;
    overflow: auto;
    background: var(--primary-background-color, #f5f7fa);
    color: var(--primary-text-color, #202933);
    font: 15px/1.5 var(--ha-font-family-body, Roboto, Arial, sans-serif);
    /* Pull text toward HA's foreground so it stays legible on tinted cards.
       A filled action reverses the foreground and card surface in both themes. */
    --accent: color-mix(in srgb, var(--primary-color, #0079ad) 57%, var(--ink));
    --ink: var(--primary-text-color, #202933);
    --muted: color-mix(in srgb, var(--secondary-text-color, #586879) 77%, var(--ink));
    --line: var(--divider-color, #d7e0e8);
    --surface: var(--ha-card-background, var(--card-background-color, #fff));
    --danger: color-mix(in srgb, var(--error-color, #b71c1c) 50%, var(--ink));
    --warn: color-mix(in srgb, var(--warning-color, #965306) 45%, var(--ink));
    --good: color-mix(in srgb, var(--success-color, #14704b) 50%, var(--ink));
    --tint: color-mix(in srgb, var(--accent) 8%, var(--surface));
  }
  * {
    box-sizing: border-box;
    min-width: 0;
  }
  main {
    max-width: 1100px;
    margin: auto;
    padding: 24px clamp(14px, 3vw, 32px) 48px;
  }
  main.edit {
    max-width: 970px;
  }
  .bar,
  .head,
  .actions,
  .meta,
  .tabs,
  .tags {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }
  .bar,
  .head {
    justify-content: space-between;
  }
  .bar {
    margin-bottom: 22px;
  }
  h1,
  h2,
  h3,
  h4,
  p {
    margin: 0;
    overflow-wrap: anywhere;
  }
  h1 {
    font-size: clamp(21px, 3.8vw, 28px);
    font-weight: 550;
    letter-spacing: -0.4px;
    line-height: 1.28;
  }
  h2 {
    font-size: 19px;
    font-weight: 550;
  }
  h3 {
    font-size: 16px;
    font-weight: 550;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  ha-menu-button {
    display: none;
  }
  :host([narrow]) ha-menu-button {
    display: block;
  }
  .card {
    background: var(--surface);
    padding: clamp(14px, 2.4vw, 24px);
    border: 1px solid var(--line);
    border-radius: var(--ha-card-border-radius, 14px);
    margin-top: 16px;
    box-shadow: var(--ha-card-box-shadow, 0 1px 3px #162c4310);
  }
  .source-card {
    padding-bottom: 14px;
  }
  .stack {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
  .grid,
  .readings,
  .tabs {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
    align-items: start;
  }
  .tabs {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
    gap: 8px;
  }
  .readings {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
    gap: 10px;
  }
  .reading {
    background: color-mix(in srgb, var(--ink) 4%, var(--surface));
    padding: 10px 14px;
    display: grid;
    gap: 2px;
    color: var(--ink);
    text-align: left;
    border-color: transparent;
    overflow-wrap: anywhere;
  }
  .reading span {
    font-weight: 400;
    font-size: 13px;
    color: var(--muted);
  }
  .reading strong {
    font-size: 19px;
    font-weight: 500;
    line-height: 1.3;
  }
  .reading:hover {
    color: var(--accent);
  }
  .muted,
  .meta,
  small,
  .hint {
    color: var(--muted);
    font-size: 13px;
    font-weight: 400;
    overflow-wrap: anywhere;
  }
  code {
    font: 13px/1.5 var(--code-font-family, monospace);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .meta {
    gap: 5px 16px;
  }
  a {
    color: var(--accent);
    text-decoration: underline;
    overflow-wrap: anywhere;
  }
  button,
  .link {
    cursor: pointer;
    min-height: 40px;
    padding: 8px 14px;
    line-height: 1.35;
    border-radius: 9px;
    border: 1px solid var(--line);
    font-size: 14px;
    font-weight: 550;
    background: var(--surface);
    color: var(--accent);
    overflow-wrap: anywhere;
  }
  button:hover,
  .link:hover {
    background: var(--tint);
    border-color: var(--accent);
  }
  button.primary {
    background: var(--accent);
    color: var(--surface);
    border-color: transparent;
  }
  button.primary:hover {
    filter: brightness(0.92);
  }
  button.active {
    background: var(--tint);
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  button:disabled,
  fieldset:disabled button,
  input:disabled,
  select:disabled {
    opacity: 0.55;
    cursor: default;
  }
  button.quiet {
    border-color: transparent;
  }
  button.danger {
    color: var(--danger);
  }
  button:focus-visible,
  summary:focus-visible,
  a:focus-visible,
  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .health,
  .tag {
    --tone: var(--muted);
    border-radius: 24px;
    padding: 5px 11px;
    background: color-mix(in srgb, var(--tone) 10%, var(--surface));
    color: var(--tone);
    font-size: 13px;
    font-weight: 550;
    overflow-wrap: anywhere;
  }
  .health::before {
    content: "";
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
    margin-right: 7px;
  }
  .available {
    --tone: var(--good);
  }
  .degraded,
  .retained {
    --tone: var(--warn);
  }
  .unavailable {
    --tone: var(--danger);
  }
  main.list > .notice {
    margin-top: 14px;
  }
  .notice,
  .callout {
    border-radius: 8px;
    padding: 12px 14px;
    background: var(--tint);
    overflow-wrap: anywhere;
  }
  .error,
  .warning {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 8%, var(--surface));
  }
  .warning {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 9%, var(--surface));
  }
  .success {
    color: var(--good);
    background: color-mix(in srgb, var(--good) 9%, var(--surface));
  }
  .source-card .actions {
    border-top: 1px solid var(--line);
    padding-top: 12px;
    gap: 6px;
  }
  .spacer {
    flex: 1;
  }
  .field {
    display: grid;
    gap: 6px;
    font-size: 13px;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  input,
  select,
  textarea {
    width: 100%;
    min-height: 44px;
    padding: 9px 11px;
    font: inherit;
    font-size: 15px;
    line-height: 1.4;
    border-radius: 8px;
    background: var(--surface);
    color: var(--ink);
    border: 1px solid var(--line);
  }
  textarea {
    min-height: 96px;
    resize: vertical;
    font-family: var(--code-font-family, monospace);
    font-size: 13px;
  }
  input[type="checkbox"],
  input[type="radio"] {
    flex: none;
    width: 18px;
    height: 18px;
    min-height: 18px;
    margin: 0;
    accent-color: var(--accent);
  }
  .check,
  .repair-option,
  .json-row {
    display: flex;
    align-items: center;
    gap: 10px;
    cursor: pointer;
    overflow-wrap: anywhere;
    min-height: 36px;
  }
  .json-row,
  .repair-option {
    padding: 9px;
    border-radius: 7px;
    min-height: 44px;
  }
  .json-row:hover,
  .repair-option:hover,
  .json-row:has(:checked),
  .repair-option:has(:checked) {
    background: var(--tint);
  }
  .json-row code,
  .repair-option code {
    margin-left: auto;
    text-align: right;
    max-width: 48%;
  }
  fieldset {
    border: 0;
    padding: 0;
    margin: 0;
  }
  .header-row {
    display: grid;
    grid-template-columns: 1fr 1.6fr auto;
    gap: 12px;
    align-items: end;
  }
  summary {
    cursor: pointer;
    color: var(--accent);
    font-weight: 500;
    padding: 6px 0;
    overflow-wrap: anywhere;
  }
  details > .stack {
    margin-top: 10px;
  }
  .results,
  .json-tree {
    max-height: 350px;
    overflow: auto;
    overscroll-behavior: contain;
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 9px;
  }
  .json-tree details {
    margin-left: 10px;
  }
  .json-tree > details {
    margin: 0;
  }
  .json-tree summary {
    color: var(--ink);
  }
  .json-use-object {
    min-height: 28px;
    font-size: 12px;
    padding: 4px 8px;
  }
  .sensor-review-row,
  .scrape-value,
  .ha-preview-entity,
  .group {
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 14px;
    overflow-wrap: anywhere;
  }
  .ha-preview-entity {
    background: color-mix(in srgb, var(--ink) 2%, var(--surface));
  }
  .match {
    display: grid;
    gap: 6px;
    text-align: left;
    width: 100%;
    padding: 12px;
  }
  .match span {
    font-weight: 400;
    color: var(--ink);
  }
  .results .match + .match {
    margin-top: 8px;
  }
  .empty {
    padding: 36px 22px;
    text-align: center;
    justify-items: center;
  }
  .empty-icon {
    color: var(--accent);
    background: var(--tint);
    border-radius: 50%;
    width: 62px;
    height: 62px;
    display: grid;
    place-items: center;
    --mdc-icon-size: 32px;
  }
  .savebar {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }
  .value-preview {
    color: var(--good);
    font-weight: 550;
  }
  .value-error {
    color: var(--danger);
  }
  .dashboard-note {
    margin: 14px 0 0;
  }
  .completion {
    border-inline-start: 4px solid var(--good);
  }
  .more-actions {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    background: var(--tint);
    padding: 6px;
    border-radius: 12px;
  }
  .more-actions button {
    background: transparent;
  }
  .more-actions button:hover {
    background: var(--surface);
  }
  .more {
    margin-inline-start: auto;
    letter-spacing: 2px;
  }
  main.guided {
    max-width: 790px;
    padding-bottom: 16px;
  }
  .guide {
    font-size: 16px;
    line-height: 1.55;
    overflow-wrap: anywhere;
    --pale: color-mix(in srgb, var(--accent) 4%, var(--surface));
  }
  .guide h2 {
    font-size: clamp(21px, 3vw, 26px);
    line-height: 1.25;
  }
  .guide h2:focus,
  .completion h2:focus {
    outline: none;
  }
  .guide .field,
  .guide small {
    font-size: 14px;
  }
  .guide summary {
    min-height: 44px;
    display: list-item;
    padding-block: 10px;
  }
  .guide progress {
    display: block;
    margin-top: 10px;
    width: 100%;
    height: 6px;
    accent-color: var(--accent);
    border-radius: 8px;
    overflow: hidden;
    border: 0;
  }
  progress::-webkit-progress-bar {
    background: var(--line);
  }
  progress::-webkit-progress-value {
    background: var(--accent);
  }
  .guide .option,
  .guide .choice,
  .guide .pick {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 14px;
    padding: 16px;
    font-size: 16px;
    color: var(--ink);
    text-align: left;
    background: var(--pale);
    border: 1px solid var(--line);
    border-radius: 12px;
    cursor: pointer;
    width: 100%;
  }
  .guide .option:hover,
  .guide .pick:hover,
  .choice:hover,
  .choice:has(:checked) {
    background: var(--tint);
    border-color: var(--accent);
  }
  .guide .choice {
    grid-template-columns: auto minmax(0, 1fr) minmax(0, 40%);
  }
  .guide .choice strong {
    text-align: right;
  }
  .guide .choice:has(:disabled) {
    opacity: 0.65;
    cursor: default;
  }
  .guide .option small,
  .choice small {
    display: block;
    margin-top: 3px;
  }
  .option .symbol {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    color: var(--accent);
    background: var(--tint);
    border-radius: 12px;
  }
  .guide .option span:last-child,
  .guide .pick span:last-child {
    color: var(--accent);
  }
  .guide .pick {
    grid-template-columns: 1fr auto;
    gap: 4px 12px;
  }
  .guide .pick strong {
    font-size: 20px;
  }
  .guide .pick span:nth-child(2) {
    grid-column: 1;
    font-weight: 400;
  }
  .guide .pick span:last-child {
    grid-column: 2;
    grid-row: 1/3;
  }
  .guide .choices {
    gap: 8px;
    max-height: min(45vh, 500px);
    overflow: auto;
    padding: 3px;
  }
  .guide .choose-list .json-row {
    min-height: 44px;
  }
  .guide .choose-list select {
    text-overflow: ellipsis;
  }
  .guide .setup-reading {
    border-top: 1px solid var(--line);
    padding-top: 12px;
  }
  .guide .quantity {
    font-size: 22px;
  }
  .guide .result {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    padding: 18px;
    border-radius: 12px;
    background: var(--tint);
  }
  .guide .result strong {
    font-size: 22px;
    color: var(--accent);
  }
  .reading-options {
    grid-column: 1/-1;
  }
  .guide .save:empty {
    display: none;
  }
  .guide-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    position: sticky;
    bottom: 0;
    z-index: 1;
    background: var(--surface);
    padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
    margin-top: 12px;
    border: 1px solid var(--line);
    border-radius: 12px;
    box-shadow: 0 -4px 14px #162c430b;
  }
  .guide button {
    min-height: 44px;
  }
  .guide-actions button.primary {
    padding-inline: 24px;
  }
  .guide :is(input, summary, button, select, textarea, [role="alert"]) {
    scroll-margin-block: 14px 90px;
  }
  .guide fieldset {
    min-inline-size: 0;
  }
  @media (max-width: 680px) {
    main {
      padding-top: 14px;
    }
    .grid,
    .tabs,
    .header-row {
      grid-template-columns: 1fr;
    }
    .bar {
      margin-bottom: 16px;
    }
    .actions {
      gap: 6px;
    }
    .guide .option,
    .guide .choice,
    .guide .pick {
      padding: 12px;
      gap: 10px;
    }
    .option .symbol {
      width: 34px;
      height: 34px;
    }
    .guide .pick {
      grid-template-columns: 1fr;
    }
    .guide .pick span:last-child {
      grid-column: 1;
      grid-row: auto;
    }
    .guide-actions {
      padding-inline: 10px;
    }
    .guide-actions button.primary {
      flex: 1;
    }
    .guided .brand h1 {
      font-size: 19px;
    }
    .source-card .actions .spacer {
      display: none;
    }
    .source-card .actions button {
      padding: 8px 10px;
    }
    button {
      padding: 9px 11px;
      min-height: 44px;
    }
    input,
    select {
      font-size: 16px;
    }
    ha-menu-button {
      display: block;
    }
    .brand {
      gap: 6px;
    }
    .json-tree details {
      margin-left: 5px;
    }
    .json-row {
      font-size: 13px;
    }
    .readings {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .reading {
      padding: 10px;
    }
    .reading:only-child {
      grid-column: span 2;
    }
    .reading strong {
      font-size: 17px;
    }
    .meta {
      gap: 4px 10px;
    }
    .card {
      padding: 14px;
    }
  }
`;
