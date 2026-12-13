import { DatabaseSync } from "node:sqlite";
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { Measure } from "./browser.ts";
import { controls, holdSearch, timeout } from "./browser.ts";
import type { ScriptReport } from "./coverage.ts";
import { highlightOption } from "./keyboard.ts";
import type { Filter, Kind, Range, Tab } from "./statistics-cases.ts";
import {
  chartCase,
  chartStates,
  ranges,
  rankingCase,
  rankingStates,
  series,
  statisticsCases,
} from "./statistics-cases.ts";
import {
  chartData,
  compact,
  formatNumber,
  rankings,
  share,
} from "./statistics-data.ts";

function card(page: Page, title: string) {
  return page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByText(title, { exact: true }) })
    .last();
}

function button(root: Locator, name: string) {
  return root.getByRole("button", { name, exact: true });
}

type Chart = ReturnType<typeof chartData>;

type Series = (typeof series)[number];

function readTooltip(text: string) {
  const [label, ...lines] = text.split("\n");
  const values: string[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    values.push(`${lines[i]} ${lines[i + 1]}`);
  }
  return { label, values: values.sort() };
}

async function checkBuckets(
  chart: Locator,
  name: string,
  data: Chart,
  visible: readonly Series[] = series,
) {
  const grid = chart.locator(".recharts-cartesian-grid-horizontal");
  await grid.scrollIntoViewIfNeeded();
  const box = await grid.boundingBox();
  if (!box || box.width === 0) {
    throw new Error(`${name} has no visible plot`);
  }
  const { x: left, y, width, height } = box;
  const tooltip = chart.locator(".recharts-tooltip-wrapper:visible");
  async function check(point: Chart[number], index: number) {
    const x =
      left +
      Math.max(1, Math.min(width - 1, (width * index) / (data.length - 1)));
    await chart.page().mouse.move(x, y + height / 2);
    const values = visible
      .map((key) => `${key} ${formatNumber(point[key])}`)
      .sort();
    await expect
      .poll(async () => (await tooltip.allInnerTexts()).map(readTooltip), {
        message: `${name}, bucket ${index + 1} at ${point.time}`,
        intervals: [16],
      })
      .toEqual([{ label: point.label, values }]);
  }
  await each(data.entries(), ([index, point]) => check(point, index));
}

type Coverage = ScriptReport["scenarios"][number];

export const statisticsCoverage: Coverage[] = [];

function coverage(exhaustive: boolean) {
  const enabled = statisticsCases(exhaustive);
  const cases = new Map<string, Coverage>();
  for (const name of statisticsCases(true)) {
    const item: Coverage = {
      name,
      status: "skipped",
      reason: enabled.has(name) ? "not reached" : "requires --exhaustive",
    };
    cases.set(name, item);
    statisticsCoverage.push(item);
  }
  return async (name: string, check: () => Promise<void>) => {
    const item = cases.get(name);
    if (!item) {
      throw new Error(`Unknown statistics case ${name}`);
    }
    try {
      await check();
      item.status = "passed";
      item.reason = undefined;
    } catch (error) {
      item.status = "failed";
      item.reason = String(error);
      throw error;
    }
  };
}

type Track = ReturnType<typeof coverage>;

async function each<T>(items: Iterable<T>, run: (item: T) => Promise<void>) {
  for (const item of items) {
    // biome-ignore lint/performance/noAwaitInLoops: Each action changes the same dashboard.
    await run(item);
  }
}

async function checkChart(
  page: Page,
  db: DatabaseSync,
  now: number,
  measure: Measure,
  exhaustive: boolean,
  track: Track,
) {
  const chart = card(page, "Queries over time");
  const ready = () =>
    page.waitForFunction(
      () =>
        document.querySelector(".recharts-area-curve[d]")?.getClientRects()
          .length,
    );
  const input = page.getByPlaceholder("Search domains or clients...");
  const touch: boolean = await page.evaluate(
    () => navigator.maxTouchPoints > 0,
  );
  async function checkPendingSearch() {
    const options = page.getByRole("option");
    await expect(options.first()).toBeVisible();
    await using pending = await holdSearch(page, "client-");
    await input.fill("client-");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(input).toBeFocused();
    await expect(options).toHaveCount(0);
    await expect(
      page.locator('[data-slot="command"] [data-slot="skeleton"]').first(),
    ).toBeVisible();
    pending.release();
    await expect(options.first()).toContainText("client-");
  }
  async function filterBy(range: Range, filter: Filter) {
    const { kind, value } = filter;
    await button(chart, "Filter chart").click();
    if (range === "24h" && kind === "Client") {
      await checkPendingSearch();
    }
    await controls(page).suggest(
      `chart ${range} ${kind}`,
      () => input.fill(value),
      value,
    );
    const option = page
      .getByRole("option")
      .filter({ has: page.getByText(value, { exact: true }) });
    const chip = chart.getByText(`${kind}: ${value}`, { exact: true });
    const action = `chart ${range} ${kind} ${value}`;
    const applied = () =>
      Promise.all([
        input.waitFor({ state: "detached" }),
        chip.waitFor(),
        ready(),
      ]);
    if (range !== "24h") {
      await measure(action, () => option.click(), applied);
    } else if (touch) {
      await input.press("End");
      await measure(action, () => option.tap(), applied);
    } else {
      await highlightOption(input, option);
      await measure(action, () => input.press("Enter"), applied, "keydown");
    }
  }

  const daily = chartData(db, now, "24h");
  await each(ranges, async (range) => {
    const base = range === "24h" ? daily : chartData(db, now, range);
    const selection = button(chart, range);
    await each(chartStates(range, exhaustive), async ({ filter, toggles }) => {
      const data = filter ? chartData(db, now, range, filter) : base;
      const name = chartCase(range, filter, series);
      await track(name, async () => {
        if (filter) {
          await filterBy(range, filter);
        } else if (range === "24h") {
          await ready();
        } else {
          await measure(`chart ${range}`, () => selection.click(), ready);
        }
        await expect(selection).toHaveAttribute("aria-pressed", "true");
        await checkBuckets(chart, name, data);
      });
      await each(toggles, async ([key, visible]) => {
        const target = chartCase(range, filter, visible);
        const action = `${target} / toggle ${key}`;
        await track(target, async () => {
          await measure(
            action,
            () => button(chart, key).click(),
            () =>
              expect(
                chart.locator(".recharts-area-curve[d]"),
                action,
              ).toHaveCount(visible.length),
          );
          await checkBuckets(chart, action, data, visible);
        });
      });
      if (filter) {
        await track(chartCase(range, undefined, series), async () => {
          const action = `clear chart ${range} ${filter.kind}`;
          const menu = filter.kind === "Client";
          if (menu) {
            await button(chart, "Filter chart").click();
          }
          const root = menu ? page.locator('[data-slot="command"]') : chart;
          await measure(
            action,
            () => button(root, "Clear filter").click(),
            ready,
          );
          if (menu) {
            await page.keyboard.press("Escape");
            await input.waitFor({ state: "detached" });
          }
          await expect(
            chart.getByText(`${filter.kind}: ${filter.value}`, { exact: true }),
          ).toHaveCount(0);
          await checkBuckets(chart, action, base);
        });
      }
    });
  });
  await track(chartCase("24h", undefined, series), async () => {
    await measure("chart 24h", () => button(chart, "24h").click(), ready);
    await checkBuckets(chart, "return to 24h", daily);
  });
}

type Rankings = ReturnType<typeof rankings>;

function topList(
  page: Page,
  kind: Kind,
  range: Range,
  data: Rankings,
  measure: Measure,
  track: Track,
) {
  const title = `Top ${kind}s`;
  const root = card(page, title);
  const rows = root.locator('[data-slot="card-content"] span');
  const pagination = root.getByRole("group", { name: `${title} pagination` });
  function expectedPage(tab: Tab, index: number, size: number) {
    const { entries, total } = data[tab];
    const start = index * size;
    const items = entries.slice(start, start + size);
    const pages = Math.ceil(entries.length / size);
    const description = `${title} ${range} ${tab}, page ${index + 1} of ${pages} (${size} rows)`;
    return {
      start,
      items,
      entries,
      total,
      pages,
      description,
      labels: items.flatMap((item) => [item.name, compact(item.count)]),
    };
  }

  async function ready(tab: Tab = "All", index = 0, size = 5) {
    const { description, labels } = expectedPage(tab, index, size);
    await expect
      .poll(() => rows.allTextContents(), {
        message: description,
        timeout,
        intervals: [16, 32, 50],
      })
      .toEqual(labels);
  }

  async function check(tab: Tab = "All", index = 0, size = 5) {
    const { start, items, entries, total, pages, description, labels } =
      expectedPage(tab, index, size);
    await expect(button(root, tab), description).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(rows, description).toHaveText(labels);
    const footer = root.locator('[data-slot="card-footer"]');
    await expect(
      footer.locator('span, [aria-current="page"]'),
      description,
    ).toHaveText(
      pages > 1
        ? [
            `${formatNumber(start + 1)}-${formatNumber(start + items.length)} of ${formatNumber(entries.length)}`,
            `${formatNumber(index + 1)} / ${formatNumber(pages)}`,
          ]
        : [],
    );
    const disabled = await pagination
      .locator("button[aria-label]")
      .evaluateAll((buttons) =>
        buttons.map((control) => control.hasAttribute("disabled")),
      );
    expect(disabled, description).toEqual(
      pages > 1 ? [index === 0, index === pages - 1] : [],
    );
    const tooltip = page
      .locator("body > div")
      .filter({ has: page.locator("p[title]") });
    async function details(item: (typeof items)[number]) {
      await root.getByText(item.name, { exact: true }).hover();
      const lines = [
        item.name,
        tab === "All" ? "Total" : "Blocked",
        share(item.count, total),
      ];
      if (tab === "All" && item.blocked) {
        lines.push("Blocked", share(item.blocked, item.count));
      }
      await expect(tooltip, description).toHaveText(lines.join(" "), {
        useInnerText: true,
      });
    }
    await each(
      items.filter((item, position) => position === 0 || item.count >= 1000),
      details,
    );
  }

  async function visit(tab: Tab, size: number, paginate: boolean) {
    const name = rankingCase(range, kind, size, tab);
    await track(name, async () => {
      await check(tab, 0, size);
      const pages = Math.ceil(data[tab].entries.length / size);
      if (!paginate || pages <= 1) {
        return;
      }
      async function move(direction: "Next" | "Previous", index: number) {
        await measure(
          `${name} / ${direction}`,
          () => button(pagination, `${direction} page`).click(),
          () => ready(tab, index, size),
        );
        await check(tab, index, size);
      }
      await move("Next", 1);
      await move("Previous", 0);
      if (pages > 2) {
        await pagination.locator('[aria-current="page"]').click();
        const input = pagination.getByRole("spinbutton");
        await input.fill(String(pages));
        await measure(
          `${name} / last`,
          () => input.press("Enter"),
          () => ready(tab, pages - 1, size),
          "keydown",
        );
        await check(tab, pages - 1, size);
      }
    });
  }

  async function select(tab: Tab, size: number) {
    const name = rankingCase(range, kind, size, tab);
    await track(name, async () => {
      await measure(
        `${name} / select`,
        () => button(root, tab).click(),
        () => ready(tab, 0, size),
      );
      await check(tab, 0, size);
    });
  }

  return { ready, visit, select };
}

async function checkRankings(
  page: Page,
  db: DatabaseSync,
  now: number,
  measure: Measure,
  exhaustive: boolean,
  track: Track,
) {
  const root = card(page, "Top Lists");
  const count = root.getByLabel("Top list rows per page");

  function lists(range: Range) {
    const list = (kind: Kind) =>
      topList(
        page,
        kind,
        range,
        rankings(db, now, range, kind),
        measure,
        track,
      );
    const domains = list("Domain");
    const clients = list("Client");
    const ready = (size = 5) =>
      Promise.all([
        domains.ready("All", 0, size),
        clients.ready("All", 0, size),
      ]);
    async function rows(size: number) {
      await count.click();
      await measure(
        `Top Lists ${range} ${size} rows`,
        () =>
          page.getByRole("option", { name: String(size), exact: true }).click(),
        () => ready(size),
      );
    }
    const changeRange = () =>
      measure(`Top Lists ${range}`, () => button(root, range).click(), ready);
    async function visit(
      size: number,
      includeBlocked: boolean,
      paginate: boolean,
    ) {
      await expect(button(root, range)).toHaveAttribute("aria-pressed", "true");
      await expect(count).toHaveText(`${size} rows`);
      await domains.visit("All", size, paginate);
      await clients.visit(
        "All",
        size,
        paginate || (range === "24h" && size === 25),
      );
      if (includeBlocked) {
        await domains.select("Blocked", size);
        await clients.select("Blocked", size);
        await domains.visit("Blocked", size, paginate);
        await domains.select("All", size);
        await clients.visit("Blocked", size, paginate);
        await clients.select("All", size);
      }
    }
    return { ready, rows, visit, changeRange };
  }

  const daily = lists("24h");
  await daily.ready();
  await each(ranges, async (range) => {
    const current = range === "24h" ? daily : lists(range);
    if (range !== "24h") {
      await current.changeRange();
    }
    const states = rankingStates(range, exhaustive);
    await each(states, async ({ size, includeBlocked }) => {
      if (size !== 5) {
        await current.rows(size);
      }
      await current.visit(
        size,
        includeBlocked,
        exhaustive || (range === "24h" && size === 5),
      );
    });
    if (states.length > 1) {
      await current.rows(5);
    }
  });
  await daily.changeRange();
  await daily.visit(5, false, false);
}

export async function checkStatistics(
  page: Page,
  file: string,
  measure: Measure,
  exhaustive = false,
): Promise<void> {
  const track = coverage(exhaustive);
  using db = new DatabaseSync(file, { readOnly: true });
  const seconds = db
    .prepare(
      "SELECT unixepoch(max(request_ts), 'subsec') AS latest FROM log_entries",
    )
    .get()?.latest;
  if (typeof seconds !== "number") {
    throw new Error(`No timestamped queries in ${file}`);
  }
  const now = Math.round(seconds * 1000);
  await checkChart(page, db, now, measure, exhaustive, track);
  await checkRankings(page, db, now, measure, exhaustive, track);
}
