import { always, eventually } from "@antithesishq/bombadil";
import {
  actions,
  extract,
  registerCustomAction,
} from "@antithesishq/bombadil/browser";
import { feedback } from "./feedback.ts";
import { modes, reasons, searches, types } from "./matrix.ts";
import type { Change, Reference } from "./walk-model.ts";
import { choose, depth, expectedPage, initial } from "./walk-model.ts";

export { noDashboardErrors } from "./feedback.ts";

let reference: Reference;
export function configure(data: Reference) {
  reference = data;
}

let selection = initial;

function rendered(document: Document, window: Window) {
  const logs = document.querySelector('[aria-label="Query Logs"]');
  const table = logs?.querySelector<HTMLTableElement>(
    'table[aria-label="Query logs"]',
  );
  const headers = Array.from(
    table?.querySelectorAll("th") ?? [],
    (cell) => cell.textContent,
  );
  const multi =
    new URL(window.location.href).searchParams.get("setup") === "multi";
  const rows = Array.from(table?.tBodies[0]?.rows ?? [])
    .filter((row) => row.cells.length > 1)
    .map((row) => {
      const value = (name: string) =>
        row.cells[headers.indexOf(name)]?.textContent ?? "";
      return [
        value("Domain"),
        value("Client Name"),
        value("Type"),
        value("Reason").replaceAll(" ", "").toUpperCase(),
        value("Server"),
      ];
    });
  const names = Array.from(
    logs?.querySelectorAll("summary [data-query-name]") ?? [],
    (node) => node.textContent,
  );
  const read = (name: string) =>
    logs?.querySelector(`[aria-label="${name}"]`)?.textContent ?? "";
  return {
    selection: { ...selection },
    multi,
    rows,
    names,
    empty:
      table?.tBodies[0]?.textContent.includes("No results found.") ?? false,
    pages:
      logs
        ?.querySelector('[aria-current="page"]')
        ?.textContent.replace(/[^0-9/]/gu, "") ?? "",
    reason: read("Filter by reason"),
    type: read("Filter by record type"),
    input:
      logs?.querySelector<HTMLInputElement>('[aria-label="Filter query logs"]')
        ?.value ?? "",
    scope:
      document.querySelector('button[aria-label^="Showing:"]')?.ariaLabel ?? "",
  };
}

function matches(
  view: ReturnType<typeof rendered>,
  { rows, pages, serverLabel }: ReturnType<typeof expectedPage>,
) {
  const { mode, reason, type, page } = view.selection;
  return (
    view.pages === `${page}/${pages}` &&
    view.type === type &&
    view.reason === reason &&
    view.input === searches[mode] &&
    (!view.multi || view.scope === serverLabel) &&
    view.empty === (rows.length === 0) &&
    rows.length === view.rows.length &&
    rows.every((wanted, index) => {
      const row = view.rows[index];
      return (
        wanted.every((value, i) => value === row?.[i]) &&
        (!view.multi || row?.[4] === "Primary") &&
        view.names[index * 2] === wanted[0] &&
        view.names[index * 2 + 1] === wanted[1]
      );
    })
  );
}

const history = extract(({ document, window }) => {
  const view = rendered(document, window);
  const expected = expectedPage(reference, selection);
  const mismatch = matches(view, expected)
    ? ""
    : JSON.stringify({ expected, actual: view });
  return {
    selection: view.selection,
    multi: view.multi,
    mismatch,
    menuOpen: !!document.querySelector(
      '[role="option"],[role="switch"][aria-label^="Showing:"]',
    ),
  };
});
export const correctHistory = always(
  eventually(() => !history.current.mismatch || feedback.current.busy).within(
    8,
    "seconds",
  ),
);
export const historyAvailable = always(
  eventually(() => !history.current.mismatch).within(900, "seconds"),
);

function press(node: Element, key: string) {
  node.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
}

async function findOption(document: Document, choice: string) {
  const end = performance.now() + 3500;
  do {
    const option = Array.from(
      document.querySelectorAll<HTMLElement>('[role="option"]'),
    ).find(
      (item) =>
        item.getClientRects().length &&
        (item.textContent === choice ||
          item.querySelector("span")?.textContent === choice),
    );
    if (option) {
      return option;
    }
    // biome-ignore lint/performance/noAwaitInLoops: Wait for the next browser paint before inspecting the menu again.
    await new Promise((resolve) => requestAnimationFrame(resolve));
  } while (performance.now() < end);
  throw new Error(`Missing option ${choice}`);
}

async function searchLogs(document: Document, mode: keyof typeof searches) {
  const input = document.querySelector('[aria-label="Filter query logs"]');
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("Missing log search");
  }
  const term = searches[mode];
  await new Promise((resolve) => requestAnimationFrame(resolve));
  input.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      pointerType: "mouse",
    }),
  );
  input.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  input.click();
  input.focus();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  input.setRangeText(term, 0, input.value.length);
  input.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      data: term,
      inputType: "insertText",
    }),
  );
  const choice = mode === "contains" ? `Domains containing "${term}"` : term;
  (await findOption(document, choice)).click();
}
const apply = registerCustomAction(
  "apply",
  async (document, _window, change: Change) => {
    const previous = selection;
    selection = choose(previous, change);
    const logs = document.querySelector('[aria-label="Query Logs"]');
    function click(label: string) {
      const button = document.querySelector<HTMLElement>(label);
      if (!button) {
        throw new Error(`Missing ${label}`);
      }
      button.click();
    }
    if ("scope" in change) {
      click('button[aria-label^="Showing:"]');
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const target = change.scope === "All" ? previous.scope : change.scope;
      click(
        `[role="switch"][aria-label="Showing: ${target === "Primary" ? "Secondary" : "Primary"}"]`,
      );
      press(document.body, "Escape");
    } else if ("page" in change) {
      click(
        `[aria-label="Query log pagination"] [aria-label="${change.page > previous.page ? "Next" : "Previous"} page"]`,
      );
    } else if ("mode" in change) {
      if (change.mode === "all") {
        click('[aria-label="Query Logs"] [aria-label="Clear filter"]');
        press(document.body, "Escape");
        return;
      }
      await searchLogs(document, change.mode);
    } else {
      const reason = "reason" in change;
      const picker = logs?.querySelector(
        `[aria-label="Filter by ${reason ? "reason" : "record type"}"]`,
      );
      if (!picker) {
        throw new Error("Missing filter");
      }
      press(picker, "Enter");
      press(
        await findOption(document, reason ? change.reason : change.type),
        "Enter",
      );
    }
  },
);

export const explore = actions(() => {
  if (
    feedback.current.busy ||
    history.current.menuOpen ||
    history.current.mismatch
  ) {
    return ["Wait"];
  }
  const { selection: state, multi } = history.current;
  const { pages } = expectedPage(reference, state);
  if (state.scope === "Secondary") {
    return [apply({ scope: "All" })];
  }
  const choices: Change[] = [
    ...types.filter((type) => type !== state.type).map((type) => ({ type })),
    ...reasons
      .filter((reason) => reason !== state.reason)
      .map((reason) => ({ reason })),
  ];
  if (state.mode === "all") {
    choices.push(...modes.slice(1).map((mode) => ({ mode })));
  } else {
    choices.push({ mode: "all" });
  }
  if (state.page > 1) {
    choices.push({ page: state.page - 1 });
  }
  if (state.page < Math.min(pages, depth)) {
    choices.push({ page: state.page + 1 });
  }
  if (multi && state.page === 1) {
    if (state.scope === "All") {
      choices.push({ scope: "Primary" }, { scope: "Secondary" });
    } else {
      choices.push({ scope: "All" });
    }
  }
  return choices.map((change) => apply(change));
});
