import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { getQueryLogs } from "../../e2e/query-logs.ts";
import type { Measure } from "./browser.ts";
import { searches } from "./matrix.ts";

const nonemptyName = /\S/u;
const viewports = [
  [320, 568],
  [390, 844],
  [639, 480],
  [640, 480],
  [767, 1024],
  [768, 1024],
  [844, 390],
  [1024, 768],
  [1440, 1000],
] as const;

type Result =
  | { name: string; status: "passed" }
  | { name: string; status: "failed"; reason: string };

interface Control {
  label: string;
  bounds: Pick<DOMRectReadOnly, "width" | "height">;
  visible: Pick<DOMRectReadOnly, "width" | "height">;
}

export function layoutIssues(
  viewport: number,
  content: number,
  controls: Control[],
) {
  return {
    overflow: Math.max(0, content - viewport),
    clipped: controls.filter(
      ({ bounds, visible }) =>
        !(visible.width && visible.height) ||
        bounds.width - visible.width > 1 ||
        bounds.height - visible.height > 1,
    ),
  };
}

function controlBounds(elements: Element[]) {
  if (!elements.length) {
    return [];
  }
  const size = ({ width, height }: DOMRectReadOnly) => ({ width, height });
  return new Promise<Control[]>((resolve) => {
    const observer = new IntersectionObserver(
      (entries) => {
        observer.disconnect();
        resolve(
          entries.map(({ target, boundingClientRect, intersectionRect }) => ({
            label:
              target.getAttribute("aria-label") ||
              target.textContent.trim() ||
              target.localName,
            bounds: size(boundingClientRect),
            visible: size(intersectionRect),
          })),
        );
      },
      {
        // Allow vertical page scrolling while keeping clips by ancestor elements.
        rootMargin: `${document.documentElement.scrollHeight}px 0px`,
      },
    );
    for (const element of elements) {
      observer.observe(element);
    }
  });
}

async function checkLayout(page: Page, required: Locator[]) {
  const roles = [
    "button",
    "combobox",
    "textbox",
    "switch",
    "link",
    "spinbutton",
    "checkbox",
    "tab",
  ] as const;
  const controls = (name?: string) =>
    roles
      .map((role) => page.getByRole(role, { name, exact: true }))
      .reduce((all, next) => all.or(next));
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  });
  const boxes = await controls().evaluateAll(controlBounds);
  const { clientWidth, scrollWidth } = await page.evaluate(() => {
    const root = document.documentElement;
    return { clientWidth: root.clientWidth, scrollWidth: root.scrollWidth };
  });
  const { overflow, clipped } = layoutIssues(clientWidth, scrollWidth, boxes);
  const issues = clipped.map(
    ({ label, bounds, visible }) =>
      `${label} clipped to ${visible.width}x${visible.height} of ${bounds.width}x${bounds.height}`,
  );
  if (overflow) {
    issues.push(`Page overflows by ${overflow}px`);
  }
  const unnamed = await controls("").count();
  if (unnamed) {
    issues.push(`Controls without an accessible name: ${unnamed}`);
  }
  const present = await Promise.all(
    required.map((control) => control.first().isVisible()),
  );
  for (const [index, control] of required.entries()) {
    if (!present[index]) {
      issues.push(`Missing ${control}`);
    }
  }
  if (issues.length) {
    throw new Error(issues.join("\n"));
  }
}

export async function checkQueryDetails(
  page: Page,
  measure: Measure,
  expected: string,
) {
  const row = getQueryLogs(page).rows.first();
  const detail = row.getByText(expected, { exact: true });
  const toggle = row.locator("summary");
  await measure(
    "Open query details",
    () => toggle.click(),
    () => expect(detail).toBeVisible(),
  );
  await measure(
    "Close query details",
    () => toggle.click(),
    () => expect(detail).toBeHidden(),
  );
}

export async function checkBlockingReason(page: Page, measure: Measure) {
  const reason = getQueryLogs(page)
    .entries.getByRole("button", { name: "BLOCKED: Group: ads" })
    .first();
  const tooltip = page.getByRole("tooltip").filter({ hasText: "Group: ads" });
  await reason.hover();
  await tooltip.waitFor({ timeout: 5000 });
  await measure(
    "Dismiss blocking reason",
    () => reason.click(),
    () => tooltip.waitFor({ state: "hidden", timeout: 5000 }),
  );
}

export async function checkUsability(
  page: Page,
  measure: Measure,
  recordType: string,
) {
  const results: Result[] = [];
  async function check(label: string, run: () => Promise<void>) {
    const name = `usability / ${label}`;
    try {
      await run();
      results.push({ name, status: "passed" });
    } catch (error) {
      const cause = error instanceof Error ? (error.cause ?? error) : error;
      results.push({ name, status: "failed", reason: String(cause) });
    }
  }

  const { region, rows } = getQueryLogs(page);
  const domain = page.getByRole("textbox", { name: "Domain to query" });
  const filter = region.getByRole("combobox", { name: "Filter query logs" });
  const required = [
    page.getByRole("main"),
    page.getByRole("heading", { level: 1, name: nonemptyName }),
    domain,
    filter,
    rows,
  ];
  const original = page.viewportSize();
  for (const [width, height] of viewports) {
    // biome-ignore lint/performance/noAwaitInLoops: Resizing changes the same dashboard.
    await check(`layout ${width}x${height}`, async () => {
      await page.setViewportSize({ width, height });
      await checkLayout(page, required);
      if (width === 390) {
        await checkQueryDetails(page, measure, recordType);
      }
      if (width === 1440) {
        await checkBlockingReason(page, measure);
      }
    });
  }
  if (original) {
    await check("restore viewport", () => page.setViewportSize(original));
  }

  const touch = await page.evaluate(() => navigator.maxTouchPoints > 0);
  const options = { timeout: 5000 };
  const activate = (target: Locator) =>
    touch ? target.tap(options) : target.click(options);
  const press = (key: string) => page.keyboard.press(key);

  await check("keyboard focus", async () => {
    await activate(domain);
    await expect(domain).toBeFocused();
    await press("Tab");
    await expect(domain).not.toBeFocused();
    await press("Shift+Tab");
    await expect(domain).toBeFocused();
  });
  await check("type and copy domain", async () => {
    await activate(domain);
    await measure(
      "type domain",
      () => page.keyboard.type(searches.domain),
      () => expect(domain).toHaveValue(searches.domain),
      "input",
    );
    await press("ControlOrMeta+a");
    await press("ControlOrMeta+c");
    await press("Backspace");
    await expect(domain).toHaveValue("");
  });
  await check(
    touch ? "tap and paste into logs" : "click and paste into logs",
    async () => {
      await activate(filter);
      await expect(filter).toBeFocused();
      const suggestion = page.getByRole("option").filter({
        has: page.getByText(searches.domain, { exact: true }),
      });
      await measure(
        "paste log search",
        () => press("ControlOrMeta+v"),
        async () => {
          await expect(filter).toHaveValue(searches.domain);
          await expect(suggestion).toBeVisible();
          await expect(filter).toHaveAttribute("aria-expanded", "true");
        },
        "input",
      );
      await press("Escape");
      await expect(filter).toHaveAttribute("aria-expanded", "false");
      await expect(suggestion).toBeHidden();
      await expect(filter).toBeFocused();
    },
  );
  await check("clear log search", async () => {
    await press("ControlOrMeta+a");
    await page.keyboard.type(searches.client);
    await expect(filter).toHaveValue(searches.client);
    await press("ControlOrMeta+a");
    await press("Backspace");
    await expect(filter).toHaveValue("");
    await press("Escape");
    await expect(filter).toHaveAttribute("aria-expanded", "false");
    await expect(filter).toBeFocused();
  });
  await check("restore dashboard", async () => {
    await press("Escape");
    for (const input of [domain, filter]) {
      // biome-ignore lint/performance/noAwaitInLoops: Clearing a field moves focus.
      if (await input.isVisible()) {
        await input.clear(options);
        await input.blur(options);
      }
    }
    await page.evaluate(() => window.scrollTo(0, 0));
  });
  return results;
}
