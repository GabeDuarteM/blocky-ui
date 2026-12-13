import { DatabaseSync } from "node:sqlite";
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { controls, timeout, visible } from "./browser.ts";
import type { Search } from "./matrix.ts";
import {
  combinations,
  filterCase,
  reasons,
  searches,
  sizes,
  types,
} from "./matrix.ts";

function toRow(row: Record<string, unknown>) {
  return {
    domain: String(row.question_name),
    client: String(row.client_name),
    type: String(row.question_type),
    reason: String(row.response_type),
  };
}

function recentRows(file: string) {
  using database = new DatabaseSync(file, { readOnly: true });
  return database
    .prepare(`
      SELECT question_name, client_name, question_type, response_type
      FROM (SELECT * FROM log_entries ORDER BY request_ts DESC LIMIT 250000)
      ORDER BY request_ts DESC, question_name, client_ip, question_type, response_type, answer
      LIMIT 250000`)
    .all()
    .map(toRow);
}

const containsLabel = /^Domains containing/u;
type Row = ReturnType<typeof toRow>;

function counts(file: string) {
  console.error("Checking filter counts against SQLite");
  using db = new DatabaseSync(file, { readOnly: true });
  const totals = db
    .prepare(`
    SELECT response_type,question_type,count(*) AS "all",
      sum(lower(question_name) = lower(?)) AS domain,
      sum(instr(lower(question_name),lower(?))>0) AS contains,
      sum(instr(lower(client_name),lower(?))>0) AS client
    FROM log_entries NOT INDEXED GROUP BY response_type,question_type
  `)
    .all(searches.domain, searches.contains, searches.client);
  return (mode: Search, reason: string, type: string) =>
    totals
      .filter(
        (row) =>
          (reason === "All Reasons" || row.response_type === reason) &&
          (type === "All Types" || row.question_type === type),
      )
      .reduce((sum, row) => sum + Number(row[mode]), 0);
}

export async function checkDashboard(page: Page, origin: string, file: string) {
  const rows = recentRows(file);
  const { card, measure, suggest } = controls(page);
  const logs = page.getByRole("region", { name: "Query Logs", exact: true });
  const filter = logs.getByLabel("Filter query logs");
  function chartReady() {
    return page.waitForFunction(() => {
      const curve = document.querySelector<SVGPathElement>(
        ".recharts-area-curve[d]",
      );
      return curve && curve.getBoundingClientRect().height > 0;
    });
  }
  const status = page.getByRole("region", { name: "Blocking Status" });

  const { domain, client, contains } = searches;
  if (rows.length < 100) {
    throw new Error("The dashboard matrix needs at least 100 synthetic rows");
  }

  function show(expected: Row[]) {
    return page.waitForFunction((wanted) => {
      const table = document.querySelector<HTMLTableElement>(
        'table[aria-label="Query logs"][aria-busy="false"]',
      );
      const body = table?.tBodies[0];
      if (!body?.getClientRects().length) {
        return false;
      }
      if (!wanted.length) {
        return body.textContent.includes("No results found.");
      }
      return (
        body.rows.length === wanted.length &&
        wanted.every((row, i) => {
          const cells = body.rows[i]?.cells;
          return (
            cells?.[2]?.textContent === row.domain &&
            cells[3]?.textContent === row.type &&
            (!row.client || cells[1]?.textContent === row.client) &&
            cells[4]?.textContent.replaceAll(" ", "").toUpperCase() ===
              row.reason
          );
        })
      );
    }, expected);
  }

  const first = rows.slice(0, 10);
  await measure(
    "page load",
    () => page.goto(origin, { waitUntil: "commit" }),
    () =>
      Promise.all([
        show(first),
        chartReady(),
        visible(status.getByText("Enabled", { exact: true })),
        visible(card("Top Domains").getByText(domain, { exact: true })),
        visible(card("Top Clients").locator(".font-mono").first()),
      ]),
    "navigation",
  );
  await logs.getByRole("switch", { name: "Auto" }).uncheck();

  async function move(direction: string, expected: Row[]) {
    await measure(
      `page ${direction}`,
      () => logs.getByLabel(`${direction} page`).click(),
      () => show(expected),
    );
  }
  await move("Next", rows.slice(10, 20));
  await move("Previous", first);

  const countFor = counts(file);
  const currentPage = logs.locator('[aria-current="page"]');
  async function select(
    label: string,
    option: string,
    expected: Row[],
    action = `${label}: ${option}`,
    count?: number,
  ) {
    await logs.getByLabel(label, { exact: true }).click();
    await measure(
      action,
      () => page.getByRole("option", { name: option, exact: true }).click(),
      () =>
        Promise.all([
          show(expected),
          count === undefined
            ? undefined
            : visible(
                currentPage.and(
                  page.getByText(
                    `1 / ${Math.max(1, Math.ceil(count / 10)).toLocaleString("en-US")}`,
                    { exact: true },
                  ),
                ),
              ),
          visible(
            logs.getByLabel(label, { exact: true }).filter({ hasText: option }),
          ),
        ]),
    );
  }

  for (const size of [...sizes.slice(1), "10"]) {
    // biome-ignore lint/performance/noAwaitInLoops: Each selection closes the same menu.
    await select("Rows per page", size, rows.slice(0, Number(size)));
  }
  async function checkPagination() {
    for (const [label, expected] of [
      ["Filter by reason", reasons],
      ["Filter by record type", types],
      ["Rows per page", sizes],
    ] as const) {
      // biome-ignore lint/performance/noAwaitInLoops: Only one menu can be open at a time.
      await logs.getByLabel(label, { exact: true }).click();
      await expect(page.getByRole("option")).toHaveText(expected);
      await page.keyboard.press("Escape");
    }

    async function jump(
      value: string,
      key: string,
      target: number,
      expected: Row[],
    ) {
      await currentPage.click();
      const input = logs.getByRole("spinbutton");
      await input.fill(value);
      await measure(
        `jump ${value || "empty"} ${key}`,
        () => input.press(key),
        () =>
          Promise.all([
            show(expected),
            expect(currentPage).toHaveText(
              new RegExp(`^${target.toLocaleString("en-US")} /`, "u"),
              { timeout },
            ),
          ]),
        "keydown",
      );
    }
    await jump("3", "Enter", 3, rows.slice(20, 30));
    await jump("1", "Escape", 3, rows.slice(20, 30));
    await jump("", "Enter", 3, rows.slice(20, 30));
    await jump("-3", "Tab", 1, first);
    await jump("0", "Enter", 1, first);
    const count = Number(
      (await currentPage.innerText()).split(" / ")[1]?.replaceAll(",", ""),
    );
    using db = new DatabaseSync(file, { readOnly: true });
    const last = db
      .prepare(
        "SELECT question_name, client_name, question_type, response_type FROM log_entries ORDER BY request_ts LIMIT 10",
      )
      .all()
      .reverse()
      .map(toRow);
    const total = countFor("all", "All Reasons", "All Types");
    expect(count).toBe(Math.ceil(total / 10));
    await jump(
      String(count + 10),
      "Enter",
      count,
      last.slice(-(total % 10 || 10)),
    );
    await expect(logs.getByLabel("Next page")).toBeDisabled();
    await jump("1", "Enter", 1, first);
    await expect(logs.getByLabel("Previous page")).toBeDisabled();
    await page.keyboard.press("Escape");
  }
  await checkPagination();

  async function matrix(mode: Search, subset: Row[]) {
    let previous = "All Reasons";
    for (const { reason, type } of combinations.slice(1)) {
      const expected = subset
        .filter(
          (row) =>
            (reason === "All Reasons" || row.reason === reason) &&
            (type === "All Types" || row.type === type),
        )
        .slice(0, 10);
      const count = countFor(mode, reason, type);
      if (expected.length !== Math.min(10, count)) {
        throw new Error(
          `Insufficient recent fixture rows for ${reason} / ${type}`,
        );
      }
      const change = reason !== previous;
      // biome-ignore lint/performance/noAwaitInLoops: Each pair changes one filter from the previous pair.
      await select(
        change ? "Filter by reason" : "Filter by record type",
        change ? reason : type,
        expected,
        filterCase(mode, reason, type),
        count,
      );
      previous = reason;
    }
    await select(
      "Filter by record type",
      "All Types",
      subset.filter((row) => row.reason === previous).slice(0, 10),
    );
    await select(
      "Filter by reason",
      "All Reasons",
      subset.slice(0, 10),
      filterCase(mode, "All Reasons", "All Types"),
      countFor(mode, "All Reasons", "All Types"),
    );
  }

  await matrix("all", rows);
  async function search(label: string, value: string, expected: Row[]) {
    const choice = label.startsWith("contains")
      ? `Domains containing "${value}"`
      : value;
    const item = page
      .getByRole("option")
      .filter({ has: page.getByText(choice, { exact: true }) });
    if (label === "domain") {
      await filter.fill("no-match.invalid");
    }
    await suggest(label, () => filter.fill(value), value, choice);
    await measure(
      label,
      () => item.click(),
      () => show(expected.slice(0, 10)),
    );
    if (label === "domain" || label === "client" || label === "contains") {
      await matrix(label, expected);
    }
    await measure(
      "clear log filter",
      () => logs.getByLabel("Clear filter").click(),
      () => show(first),
    );
    await page.keyboard.press("Escape");
  }
  await search(
    "domain",
    domain,
    rows.filter((row) => row.domain === domain),
  );
  await search(
    "client",
    client,
    rows.filter((row) =>
      row.client.toLowerCase().includes(client.toLowerCase()),
    ),
  );
  await search(
    "contains",
    contains,
    rows.filter((row) =>
      row.domain.toLowerCase().includes(contains.toLowerCase()),
    ),
  );
  await search("contains no matches", "no-match.invalid", []);

  for (const term of ["%", "_", "!", "漢字", `${"a".repeat(63)}.invalid`]) {
    // biome-ignore lint/performance/noAwaitInLoops: Searches share a single input.
    await search(
      `contains ${term}`,
      term,
      rows.filter((row) => row.domain.includes(term)),
    );
  }
  await filter.fill("  ");
  await expect(page.getByText(containsLabel)).toHaveCount(0);
  await filter.press("Escape");
  await filter.fill("   No-Match.invalid   ");
  const choice = 'Domains containing "No-Match.invalid"';
  await expect(page.getByText(choice, { exact: true })).toBeVisible();
  await measure(
    "keyboard contains",
    () => filter.press("Enter"),
    () => show([]),
    "keydown",
  );
  await measure(
    "clear keyboard search",
    () => logs.getByLabel("Clear filter").click(),
    () => show(first),
  );
  await page.keyboard.press("Escape");
}
