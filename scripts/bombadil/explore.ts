import { always, eventually } from "@antithesishq/bombadil";
import {
  actions,
  extract,
  registerCustomAction,
  weighted,
} from "@antithesishq/bombadil/browser";
import { defaultActions } from "@antithesishq/bombadil/browser/defaults";
import { feedback } from "./feedback.ts";
import { matchingReasons } from "./log-reason.ts";
import { validPage } from "./pagination.ts";

export {
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";
export { noDashboardErrors } from "./feedback.ts";

const logs = extract(({ document }) => {
  const table = document.querySelector<HTMLTableElement>(
    'table[aria-label="Query logs"]',
  );
  if (!table || table.getAttribute("aria-busy") === "true") {
    return null;
  }
  const headers = Array.from(
    table.querySelectorAll("th"),
    (cell) => cell.textContent,
  );
  const rows = Array.from(table.tBodies[0]?.rows ?? []).filter(
    (row) => row.cells.length > 1,
  );
  function column(name: string) {
    const index = headers.indexOf(name);
    return rows.map((row) => row.cells[index]?.textContent ?? "");
  }
  return {
    size:
      document.querySelector('[aria-label="Rows per page"]')?.textContent ?? "",
    type:
      document.querySelector('[aria-label="Filter by record type"]')
        ?.textContent ?? "",
    types: column("Type"),
    reasons: column("Reason"),
    reason:
      document.querySelector('[aria-label="Filter by reason"]')?.textContent ??
      "",
    domains: column("Domain"),
    mobile: Array.from(
      document.querySelectorAll('ul[aria-label="Query log entries"] summary'),
      (summary) =>
        summary.querySelector("[data-query-name]")?.textContent ?? "",
    ),
  };
});

function logEntriesMatch(): boolean {
  if (!logs.current) {
    return true;
  }
  const { size, type, types, domains, mobile, reason, reasons } = logs.current;
  return (
    domains.length === mobile.length &&
    domains.every((domain, index) => domain === mobile[index]) &&
    domains.length <= Number.parseInt(size, 10) &&
    matchingReasons(reason, reasons) &&
    (type === "All Types" || types.every((value) => value === type))
  );
}
export const matchingLogEntries = always(
  eventually(logEntriesMatch).within(8, "seconds"),
);

const dashboard = extract(({ document, window }) => {
  const mode = new URL(window.location.href).searchParams.get("setup");
  const picker = document.querySelector('[aria-label^="Showing:"]');
  const logTable = document.querySelector('table[aria-label="Query logs"]');
  const demo = document.querySelector('[aria-label="Demo configuration"]');
  const text = document.querySelector("main")?.textContent ?? "";
  return {
    actions:
      document.querySelector('[aria-label="Blocking Status"]') !== null &&
      text.includes("Operations") &&
      document.querySelector('[aria-label="Domain to query"]') !== null,
    mode,
    aggressive: new URL(window.location.href).searchParams.has("aggressive"),
    demo: !!demo,
    logTable: !!logTable,
    online:
      picker?.textContent?.includes(
        mode === "sources" ? "3/3 online" : "2/2 online",
      ) ?? false,
    healthy:
      text.includes("Total Queries") &&
      text.includes("Top Domains") &&
      text.includes("Top Clients") &&
      text.includes("Queries over time") &&
      !text.includes("Showing available data"),
    pages: Array.from(
      document.querySelectorAll('[aria-current="page"]'),
      (button) => button.textContent.trim(),
    ),
    canQuery:
      document.querySelector(
        '[aria-label="Query Tool"] button[type="submit"]:enabled',
      ) !== null,
  };
});

function expectedSetup() {
  const view = dashboard.current;
  if (!view.actions) {
    return false;
  }
  if (view.mode === "demo") {
    return view.demo;
  }
  if (view.demo || !view.healthy) {
    return false;
  }
  if (view.mode === "statistics") {
    return !view.logTable;
  }
  if (view.mode === "scale") {
    return logs.current !== null;
  }
  return (
    (view.mode === "multi" || view.mode === "sources") &&
    view.online &&
    logs.current !== null
  );
}

export const dashboardAvailable = always(
  eventually(() => large() || expectedSetup()).within(8, "seconds"),
);
export const scaleDashboardAvailable = always(
  eventually(expectedSetup).within(900, "seconds"),
);

export const validPages = always(() =>
  dashboard.current.pages.every(validPage),
);

const lookup = registerCustomAction(
  "lookup",
  async (document, window, domain: string) => {
    const input = document.querySelector<HTMLInputElement>(
      '[aria-label="Domain to query"]',
    );
    if (!input) {
      return;
    }
    input.setRangeText(domain, 0, input.value.length);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    input.form?.requestSubmit();
  },
);

function large() {
  return (
    dashboard.current.mode === "scale" ||
    dashboard.current.mode === "multi" ||
    dashboard.current.mode === "sources"
  );
}
function ready(): boolean {
  if (dashboard.current.aggressive && dashboard.current.actions) {
    return true;
  }
  return !feedback.current.busy && expectedSetup() && logEntriesMatch();
}

const untried = defaultActions.filter((action) => {
  if (!ready() || typeof action !== "object" || !("Click" in action)) {
    return false;
  }
  const { x, y } = action.Click.point;
  const { targets } = feedback.current;
  const retry = targets.some((target) => target.retry);
  return targets.some(
    (target) => (!retry || target.retry) && target.x === x && target.y === y,
  );
});

export const explore = weighted([
  [80, untried],
  [
    20,
    defaultActions.filter(
      (action) => ready() && (!large() || action !== "Reload"),
    ),
  ],
  [
    1,
    actions(() => {
      if (!ready()) {
        return ["Wait"];
      }
      return dashboard.current.canQuery
        ? [lookup("qa.internal.net"), lookup("blocked.test")]
        : [];
    }),
  ],
]);
