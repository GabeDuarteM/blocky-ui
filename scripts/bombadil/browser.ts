import type { Locator, Page, Route } from "@playwright/test";
import { expect } from "@playwright/test";
export const timeout = 900_000;
export type Measure = ReturnType<typeof controls>["measure"];
export function visible(locator: Locator, expected = true) {
  return expect
    .poll(() => locator.isVisible(), {
      intervals: [16],
      timeout,
      message: locator.toString(),
    })
    .toBe(expected);
}

export async function holdSearch(page: Page, term: string) {
  const { origin } = new URL(page.url());
  const pattern = (url: URL) =>
    url.origin === origin && decodeURIComponent(url.search).includes(term);
  const gate = Promise.withResolvers<void>();
  async function hold(route: Route) {
    await gate.promise;
    await route.continue();
  }
  await page.route(pattern, hold);
  return {
    pattern,
    release: gate.resolve,
    async [Symbol.asyncDispose]() {
      gate.resolve();
      await page.unroute(pattern, hold);
    },
  };
}

export let currentAction = "setup";
export let currentIndex = 0;
export const samples: { action: string; ms: number }[] = [];

export function controls(page: Page) {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const card = (name: string) =>
    page
      .locator('[data-slot="card"]')
      .filter({ has: page.getByText(name, { exact: true }) });
  async function measure(
    action: string,
    trigger: () => Promise<unknown>,
    ready: () => Promise<unknown>,
    eventType:
      | "navigation"
      | "pointerdown"
      | "input"
      | "keydown" = "pointerdown",
  ) {
    currentAction = action;
    currentIndex = samples.length;
    console.error(`Measuring ${action}`);
    await page.evaluate((type) => {
      if (type === "navigation") {
        return;
      }
      performance.clearMarks("action");
      window.addEventListener(
        type,
        (event) => {
          performance.mark("action", { startTime: event.timeStamp });
        },
        { capture: true, once: true },
      );
    }, eventType);
    try {
      await trigger();
      await ready();
    } catch (error) {
      const current = await page
        .locator("body")
        .innerText({ timeout: 1000 })
        .catch(() => "Page unavailable");
      throw new Error(
        `Failed ${action}. Dashboard:\n${current.slice(0, 4000)}`,
        { cause: error },
      );
    }
    const ms = await page.evaluate(async (navigation) => {
      const start = navigation
        ? 0
        : performance.getEntriesByName("action")[0]?.startTime;
      if (start === undefined) {
        throw new Error("Missing interaction timestamp");
      }
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      return performance.now() - start;
    }, eventType === "navigation");
    samples.push({ action, ms: Math.round(ms * 100) / 100 });
    console.error(`${action} took ${Math.round(ms)} ms`);
  }

  async function suggest(
    label: string,
    fill: () => Promise<void>,
    query: string,
    choice = query,
  ) {
    await measure(
      `suggest ${label}`,
      fill,
      () =>
        page.waitForFunction(
          ({ expected, search }) => {
            if (
              document.querySelector(
                '[data-slot="combobox-list"][aria-busy="true"]',
              )
            ) {
              return false;
            }
            const names = Array.from(
              document.querySelectorAll('[role="option"] span:first-of-type'),
            )
              .filter((span) => span.getClientRects().length)
              .map((span) => span.textContent);
            return (
              names.includes(expected) &&
              names.every(
                (name) =>
                  name.startsWith("Domains containing") ||
                  name.toLowerCase().includes(search.toLowerCase()),
              )
            );
          },
          { expected: choice, search: query },
        ),
      "input",
    );
  }

  return { button, card, measure, suggest };
}
