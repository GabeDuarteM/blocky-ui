import { always, eventually } from "@antithesishq/bombadil";
import {
  actions,
  extract,
  registerCustomAction,
} from "@antithesishq/bombadil/browser";
import { domains, liveQueries, queries } from "./fixture.js";

export * from "@antithesishq/bombadil/browser/defaults/properties";
export { noDashboardErrors } from "./feedback.ts";

const pageSize = 10;
let page = 1;
let filter = "";
let choosing = false;
let enabled = true;

function options(document: Document) {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}

function blockingButton(document: Document, label: string) {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Blocking Status"] button',
    ),
  ).find((button) => button.textContent === label);
}

const dashboard = extract(({ document }) => {
  const pagination = document.querySelector<HTMLElement>(
    '[aria-label="Query log pagination"]',
  );
  const status = document.querySelector<HTMLElement>(
    '[aria-label="Blocking Status"]',
  );
  return {
    page,
    filter,
    choosing,
    enabled,
    pageLabel: pagination?.textContent ?? "",
    previous:
      pagination?.querySelector<HTMLButtonElement>(
        '[aria-label="Previous page"]',
      )?.disabled === false,
    next:
      pagination?.querySelector<HTMLButtonElement>('[aria-label="Next page"]')
        ?.disabled === false,
    rows: Array.from(
      document.querySelectorAll<HTMLTableRowElement>(
        'tbody[aria-label="Query log entries"] tr',
      ),
      (row) => row.cells[2]?.textContent ?? "",
    ),
    input:
      document.querySelector<HTMLInputElement>(
        '[aria-label="Filter query logs"]',
      )?.value ?? "",
    suggestions: options(document).map(
      (option) => option.querySelector("span")?.textContent ?? "",
    ),
    status: status?.querySelector('[data-slot="badge"]')?.textContent ?? "",
    canToggle:
      blockingButton(document, enabled ? "Disable" : "Enable")?.disabled ===
      false,
  };
});

function logsMatch() {
  const view = dashboard.current;
  const rows = [...queries, ...liveQueries]
    .filter((name) => !view.filter || name === view.filter)
    .reverse();
  const pages = Math.ceil(rows.length / pageSize);
  const expected = rows.slice((view.page - 1) * pageSize, view.page * pageSize);
  return (
    view.pageLabel === `${view.page} / ${pages}` &&
    view.previous === view.page > 1 &&
    view.next === view.page < pages &&
    view.input === view.filter &&
    view.rows.length === expected.length &&
    expected.every((name, index) => view.rows[index] === name) &&
    (!view.choosing || domains.every((name) => view.suggestions.includes(name)))
  );
}

function blockingMatches() {
  const view = dashboard.current;
  return (
    view.canToggle && view.status === (view.enabled ? "Enabled" : "Disabled")
  );
}

export const correctLogPage = always(
  eventually(logsMatch).within(8, "seconds"),
);
export const correctBlockingStatus = always(
  eventually(blockingMatches).within(8, "seconds"),
);

const move = registerCustomAction(
  "move",
  (document, _window, delta: number) => {
    page += delta;
    const direction = delta > 0 ? "Next" : "Previous";
    document
      .querySelector<HTMLButtonElement>(
        `[aria-label="Query log pagination"] [aria-label="${direction} page"]`,
      )
      ?.click();
    return Promise.resolve();
  },
);

const openFilter = registerCustomAction("openFilter", (document) => {
  choosing = true;
  const input = document.querySelector<HTMLInputElement>(
    '[aria-label="Filter query logs"]',
  );
  input?.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
  );
  input?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  input?.click();
  return Promise.resolve();
});

const select = registerCustomAction(
  "select",
  (document, _window, domain: string) => {
    choosing = false;
    page = 1;
    filter = domain;
    if (domain) {
      options(document)
        .find((option) => option.querySelector("span")?.textContent === domain)
        ?.click();
    } else {
      document
        .querySelector<HTMLButtonElement>('[aria-label="Clear filter"]')
        ?.click();
    }
    return Promise.resolve();
  },
);

const toggle = registerCustomAction("toggle", (document) => {
  enabled = !enabled;
  blockingButton(document, enabled ? "Enable" : "Disable")?.click();
  return Promise.resolve();
});

export const explore = actions(() => {
  if (!(logsMatch() && blockingMatches())) {
    return ["Wait"];
  }
  const view = dashboard.current;
  if (view.choosing) {
    return domains.map((domain) => select(domain));
  }
  const choices = [toggle(), view.filter ? select("") : openFilter()];
  if (view.previous) {
    choices.push(move(-1));
  }
  if (view.next) {
    choices.push(move(1));
  }
  return choices;
});
