import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";
import { commandFailure, demoOutage, queryFailure } from "./demo-outage.ts";
import { installInventory } from "./inventory.ts";
import { createLoadingTracker, timingBudgetMs } from "./loading.ts";
import { installLoading } from "./loading-regions.ts";
import { busySelector, errorSelector } from "./selectors.ts";

const expectedToasts = new WeakMap<Element, string>();

export const feedback = extract(({ document, console, errors }) => {
  const read = document.readDashboardControls ?? installInventory(document);
  const readLoading =
    document.readLoading ??
    installLoading(
      document,
      busySelector,
      createLoadingTracker<Element>(timingBudgetMs),
    );
  const visible = (selector: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
      (node) => node.getClientRects().length,
    );
  const inventory = read();
  const expected: string[] = [];
  const problems: string[] = [];
  for (const node of visible(errorSelector)) {
    const text = node.textContent.trim();
    if (!text) {
      continue;
    }
    if (
      inventory.demoOffline &&
      (text === queryFailure || text === commandFailure)
    ) {
      expectedToasts.set(node, text);
    }
    if (
      expectedToasts.get(node) === text ||
      (inventory.demoOffline && text.startsWith("Unreachable: "))
    ) {
      expected.push(text);
    } else {
      problems.push(text);
    }
  }
  const controls = visible(
    'button,input,summary,[role="option"],[role="switch"],[role="combobox"]',
  )
    .map((node) => node.getAttribute("aria-label") || node.textContent.trim())
    .filter(Boolean);
  return {
    ...inventory,
    loading: readLoading(),
    expected,
    controls,
    busy:
      visible(`${busySelector},[aria-label*="total pages unavailable"]`)
        .length > 0,
    errors: [
      ...problems,
      ...errors.uncaughtExceptions.map((error) => error.text),
      ...console
        .filter(
          (entry) =>
            entry.level === "error" &&
            !demoOutage(inventory.demoOffline, expected, String(entry.args[0])),
        )
        .map((entry) => JSON.stringify(entry.args)),
    ],
  };
});

export const noDashboardErrors = always(
  () => feedback.current.errors.length === 0,
);
