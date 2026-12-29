import { css } from "lit";

export const styles = css`
  :host {
    display: block;
    height: 100%;
    overflow: auto;
    background: var(--primary-background-color, #f5f7fa);
    color: var(--primary-text-color, #202933);
    font: 15px/1.5 var(--ha-font-family-body, Roboto, Arial, sans-serif);
    --accent: color-mix(in srgb, var(--primary-color, #0079ad) 73%, var(--ink));
    --ink: var(--primary-text-color, #202933);
    --muted: var(--secondary-text-color, #586879);
    --line: var(--divider-color, #d7e0e8);
    --surface: var(--ha-card-background, var(--card-background-color, #fff));
    --danger: color-mix(in srgb, var(--error-color, #b71c1c) 72%, var(--ink));
    --warn: color-mix(in srgb, var(--warning-color, #965306) 60%, var(--ink));
    --good: color-mix(in srgb, var(--success-color, #14704b) 70%, var(--ink));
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
    color: var(--text-primary-color, #fff);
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
    .source-card .actions {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .source-card .actions .spacer {
      display: none;
    }
    .source-card .actions button {
      padding: 8px 4px;
    }
    .source-card .actions button:first-child {
      grid-column: span 2;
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
