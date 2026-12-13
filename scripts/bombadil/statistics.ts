import { DatabaseSync } from "node:sqlite";
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { format } from "date-fns";
import {
  expectedChart,
  RANGES,
} from "../../src/server/logs/__tests__/chart-model.ts";
import type { Measure } from "./browser.ts";
import { controls, timeout } from "./browser.ts";

type Range = keyof typeof RANGES;
const timeLabels = {
  "1h": "HH:mm",
  "24h": "HH:mm",
  "7d": "EEE HH:mm",
  "30d": "MMM d",
};
const columns = { Domain: "question_name", Client: "client_name" };
type Kind = keyof typeof columns;
interface Filter {
  kind: Kind;
  value: string;
}

function timestamp(ms: number) {
  return new Date(ms).toISOString().slice(0, -1).replace("T", " ");
}

function chartData(
  db: DatabaseSync,
  now: number,
  range: Range,
  filter?: Filter,
) {
  const { length, bucket } = RANGES[range];
  const query = db.prepare(`
    SELECT count(*) AS total,
      count(*) FILTER (WHERE response_type = 'BLOCKED') AS blocked,
      count(*) FILTER (WHERE response_type = 'CACHED') AS cached
    FROM log_entries WHERE request_ts >= ? AND request_ts < ?
    ${filter ? `AND instr(lower(${columns[filter.kind]}), lower(?)) > 0` : ""}`);
  return expectedChart([], range, now).map(({ time }) => {
    const start = Date.parse(time);
    const counts = query.get(
      timestamp(Math.max(now - length, start)),
      timestamp(start + bucket),
      ...(filter ? [filter.value] : []),
    );
    return {
      time,
      label: format(start, timeLabels[range]),
      Total: Number(counts?.total),
      Blocked: Number(counts?.blocked),
      Cached: Number(counts?.cached),
    };
  });
}

function rankings(db: DatabaseSync, now: number, range: Range, kind: Kind) {
  const rows = db
    .prepare(`
    SELECT coalesce(${columns[kind]}, 'unknown') AS name, count(*) AS total,
      count(*) FILTER (WHERE response_type = 'BLOCKED') AS blocked
    FROM log_entries WHERE request_ts >= ? GROUP BY name`)
    .all(timestamp(now - RANGES[range].length));
  function rank(field: "total" | "blocked") {
    const entries = rows
      .map((row) => ({
        name: String(row.name),
        count: Number(row[field]),
        blocked: Number(row.blocked),
      }))
      .filter((entry) => entry.count > 0)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    return {
      entries,
      total: entries.reduce((sum, entry) => sum + entry.count, 0),
    };
  }
  return { All: rank("total"), Blocked: rank("blocked") };
}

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
const series = ["Total", "Blocked", "Cached"] as const;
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
  for (const [index, point] of data.entries()) {
    // biome-ignore lint/performance/noAwaitInLoops: The chart only displays one tooltip at a time.
    await check(point, index);
  }
}

async function checkChart(
  page: Page,
  db: DatabaseSync,
  now: number,
  measure: Measure,
) {
  const chart = card(page, "Queries over time");
  const ready = () =>
    page.waitForFunction(
      () =>
        document.querySelector(".recharts-area-curve[d]")?.getClientRects()
          .length,
    );
  const daily = chartData(db, now, "24h");
  async function change(action: string, control: Locator, data: Chart) {
    await measure(action, () => control.click(), ready);
    await checkBuckets(chart, action, data);
  }
  async function filterBy(filter: Filter) {
    const { kind, value } = filter;
    const filtered = chartData(db, now, "24h", filter);
    await button(chart, "Filter chart").click();
    await controls(page).suggest(
      `chart ${kind}`,
      () => page.getByPlaceholder("Search domains or clients...").fill(value),
      value,
    );
    const option = page
      .getByRole("option")
      .filter({ has: page.getByText(value, { exact: true }) });
    await change(`chart 24h ${kind} ${value}`, option, filtered);
    const chip = chart.getByText(`${kind}: ${value}`, { exact: true });
    await expect(chip).toBeVisible();
    await change(`clear chart ${kind}`, button(chart, "Clear filter"), daily);
    await expect(chip).toHaveCount(0);
  }
  async function rangeChange(range: Range) {
    const data = range === "24h" ? daily : chartData(db, now, range);
    const control = button(chart, range);
    await change(`chart ${range}`, control, data);
    await expect(control).toHaveAttribute("aria-pressed", "true");
    return data;
  }
  async function toggle(key: Series, visible: readonly Series[], data: Chart) {
    const action = `chart toggle ${key}, showing ${visible.join(", ")}`;
    await measure(
      action,
      () => button(chart, key).click(),
      () =>
        expect(chart.locator(".recharts-area-curve[d]"), action).toHaveCount(
          visible.length,
        ),
    );
    await checkBuckets(chart, action, data, visible);
  }
  await ready();
  await expect(button(chart, "24h")).toHaveAttribute("aria-pressed", "true");
  await checkBuckets(chart, "initial chart 24h", daily);
  await filterBy({ kind: "Domain", value: "example.test" });
  await filterBy({ kind: "Client", value: "client-1" });
  const hour = await rangeChange("1h");
  await toggle("Total", ["Blocked", "Cached"], hour);
  await toggle("Cached", ["Blocked"], hour);
  await toggle("Blocked", ["Blocked"], hour);
  await toggle("Total", ["Total", "Blocked"], hour);
  await toggle("Cached", series, hour);
  await rangeChange("7d");
  await rangeChange("30d");
  await rangeChange("24h");
}

type Rankings = ReturnType<typeof rankings>;
type Tab = keyof Rankings;

function formatNumber(value: number) {
  return value.toLocaleString("en-US");
}

function compact(count: number) {
  if (count < 1000) {
    return formatNumber(count);
  }
  const millions = count >= 1_000_000;
  return (
    (count / (millions ? 1_000_000 : 1000)).toLocaleString("en-US", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }) + (millions ? "M" : "K")
  );
}

function share(count: number, total: number) {
  return `${formatNumber(count)} (${((count / total) * 100).toFixed(1)}%)`;
}

function topList(
  page: Page,
  kind: Kind,
  range: Range,
  data: Rankings,
  measure: Measure,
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
    for (const [i, item] of items.entries()) {
      if (i === 0 || item.count >= 1000) {
        // biome-ignore lint/performance/noAwaitInLoops: Hovering a row dismisses the previous detail card.
        await details(item);
      }
    }
  }

  async function select(tab: Tab) {
    await measure(
      `${title} ${range} ${tab}`,
      () => button(root, tab).click(),
      () => ready(tab),
    );
    await check(tab);
  }
  async function move(
    direction: "Previous" | "Next",
    tab: Tab = "All",
    size = 5,
  ) {
    await measure(
      `${title} ${tab} ${direction}`,
      () => button(pagination, `${direction} page`).click(),
      () => ready(tab, direction === "Next" ? 1 : 0, size),
    );
    await check(tab, direction === "Next" ? 1 : 0, size);
  }
  async function lastPage() {
    const last = Math.ceil(data.All.entries.length / 5);
    await pagination.locator('[aria-current="page"]').click();
    const input = pagination.getByRole("spinbutton");
    await input.fill(String(last));
    await input.press("Enter");
    await ready("All", last - 1);
    await check("All", last - 1);
  }
  return { ready, check, select, move, lastPage };
}

async function checkRankings(
  page: Page,
  db: DatabaseSync,
  now: number,
  measure: Measure,
) {
  const root = card(page, "Top Lists");
  const count = root.getByLabel("Top list rows per page");
  function lists(range: Range) {
    const list = (kind: Kind) =>
      topList(page, kind, range, rankings(db, now, range, kind), measure);
    const domains = list("Domain");
    const clients = list("Client");
    const ready = (size = 5) =>
      Promise.all([
        domains.ready("All", 0, size),
        clients.ready("All", 0, size),
      ]);
    async function check(size = 5) {
      await expect(button(root, range)).toHaveAttribute("aria-pressed", "true");
      await expect(count).toHaveText(`${size} rows`);
      await domains.check("All", 0, size);
      await clients.check("All", 0, size);
    }
    async function tabs() {
      await domains.select("Blocked");
      await clients.select("Blocked");
      if (range === "24h") {
        await clients.move("Next", "Blocked");
        await clients.move("Previous", "Blocked");
      }
      await domains.select("All");
      await clients.check("Blocked");
      await clients.select("All");
    }
    return { domains, clients, check, ready, tabs };
  }
  const daily = lists("24h");
  async function rows(size: number) {
    await count.click();
    await measure(
      `Top Lists ${size} rows`,
      () =>
        page.getByRole("option", { name: String(size), exact: true }).click(),
      () => daily.ready(size),
    );
    await daily.check(size);
  }
  async function changeRange(range: Range) {
    const next = range === "24h" ? daily : lists(range);
    await measure(
      `Top Lists ${range}`,
      () => button(root, range).click(),
      next.ready,
    );
    await next.check();
    if (range !== "24h") {
      await next.tabs();
    }
  }
  await daily.ready();
  await daily.check();
  await daily.domains.move("Next");
  await daily.clients.move("Next");
  await daily.domains.check("All", 1);
  await daily.domains.move("Previous");
  await daily.clients.move("Previous");
  await daily.domains.lastPage();
  await daily.clients.lastPage();
  await daily.tabs();
  await daily.domains.move("Next");
  await daily.clients.move("Next");
  await rows(10);
  await rows(25);
  await daily.clients.move("Next", "All", 25);
  await rows(50);
  await rows(5);
  await daily.domains.move("Next");
  await daily.clients.move("Next");
  await changeRange("1h");
  await changeRange("7d");
  await changeRange("30d");
  await changeRange("24h");
}

export async function checkStatistics(
  page: Page,
  file: string,
  measure: Measure,
): Promise<void> {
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
  await checkChart(page, db, now, measure);
  await checkRankings(page, db, now, measure);
}
