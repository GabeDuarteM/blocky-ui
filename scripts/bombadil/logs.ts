import { ok } from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { controls, holdSearch, timeout, visible } from "./browser.ts";
import type { ScriptReport } from "./coverage.ts";
import { highlightOption } from "./keyboard.ts";
import { logPages } from "./log-pages.ts";
import type { Row } from "./log-samples.ts";
import { logSamples, toRow } from "./log-samples.ts";
import type { Search } from "./matrix.ts";
import {
  combinations,
  filterCase,
  filterCases,
  reasons,
  searches,
  sizes,
  types,
} from "./matrix.ts";
import { checkUsability } from "./usability.ts";
import { writeWalk } from "./walk-data.ts";

const containsLabel = /^Domains containing/u;
type Coverage = ScriptReport["scenarios"][number];
export const logCoverage: Coverage[] = [];

function inventory(exhaustive: boolean) {
  const cases = new Map<string, Coverage>();
  const steps = logPages(0, true);
  for (const action of filterCases) {
    for (const step of steps) {
      const name = action + step.suffix;
      const reason =
        exhaustive || step.baseline ? "not reached" : "requires --exhaustive";
      const item: Coverage = { name, status: "skipped", reason };
      logCoverage.push(item);
      cases.set(name, item);
    }
  }
  return cases;
}

export async function checkDashboard(
  page: Page,
  origin: string,
  file: string,
  {
    mobile,
    exhaustive,
    output,
  }: { mobile: boolean; exhaustive: boolean; output: string },
) {
  const cases = inventory(exhaustive);
  using db = new DatabaseSync(file, { readOnly: true });
  const rows = db
    .prepare(`
    SELECT request_ts, question_name, client_name, question_type, response_type
    FROM log_entries ORDER BY request_ts DESC, question_name, client_ip, question_type, response_type, answer
    LIMIT 100`)
    .all()
    .map(toRow);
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

  function show(expected: Row[]) {
    return page.waitForFunction(
      ({ wanted, compact }) => {
        const body = document.querySelector(
          `${compact ? "ul" : "tbody"}[aria-label="Query log entries"][aria-busy="false"]`,
        );
        if (!body?.getClientRects().length) {
          return false;
        }
        if (!wanted.length) {
          return body.textContent.includes("No results found.");
        }
        const time = new Intl.DateTimeFormat("en-US", {
          year: "2-digit",
          month: "numeric",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit",
        });
        return (
          body.children.length === wanted.length &&
          wanted.every((row, i) => {
            const item = body.children[i];
            if (!item) {
              return false;
            }
            const date = new Date(`${row.timestamp.replace(" ", "T")}Z`);
            if (compact) {
              const names = item.querySelectorAll("summary [data-query-name]");
              const recordType = Array.from(item.querySelectorAll("dt")).find(
                (label) => label.textContent === "Record type",
              );
              return (
                names[0]?.textContent === row.domain &&
                names[1]?.textContent === row.client &&
                item.querySelector<HTMLTimeElement>("summary time")
                  ?.dateTime === date.toISOString() &&
                item
                  .querySelector('summary [data-slot="badge"]')
                  ?.textContent.toUpperCase() === row.reason &&
                recordType?.nextElementSibling?.textContent === row.type
              );
            }
            const cells = item.children;
            return (
              cells[0]?.textContent === time.format(date) &&
              cells[2]?.textContent === row.domain &&
              cells[3]?.textContent === row.type &&
              cells[1]?.textContent === row.client &&
              cells[4]?.textContent.replaceAll(" ", "").toUpperCase() ===
                row.reason
            );
          })
        );
      },
      { wanted: expected, compact: mobile },
    );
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
  ok(first[0], "Missing latest query");
  logCoverage.push(...(await checkUsability(page, measure, first[0].type)));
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

  console.error("Checking filter counts and pages against SQLite");
  const sample = logSamples(db, exhaustive, `${output}/log-samples.json`);
  writeWalk(sample, `${output}/walk.mjs`);
  const currentPage = logs.locator('[aria-current="page"]');
  async function select(
    label: string,
    option: string,
    expected: Row[],
    action = `${label}: ${option}`,
    pages?: number,
  ) {
    await logs.getByLabel(label, { exact: true }).click();
    await measure(
      action,
      () => page.getByRole("option", { name: option, exact: true }).click(),
      () =>
        Promise.all([
          show(expected),
          pages === undefined
            ? undefined
            : visible(
                currentPage.and(
                  page.getByText(`1 / ${pages.toLocaleString("en-US")}`, {
                    exact: true,
                  }),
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
  async function jump(
    value: string,
    key: string,
    target: number,
    expected: Row[],
    action = `jump ${value || "empty"} ${key}`,
    pages?: number,
  ) {
    await currentPage.click();
    const input = logs.getByRole("spinbutton");
    await input.fill(value);
    await measure(
      action,
      () => input.press(key),
      () =>
        Promise.all([
          show(expected),
          expect(currentPage).toHaveText(
            pages === undefined
              ? new RegExp(`^${target.toLocaleString("en-US")} /`, "u")
              : `${target.toLocaleString("en-US")} / ${pages.toLocaleString("en-US")}`,
            { timeout },
          ),
        ]),
      "keydown",
    );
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

    await jump("3", "Enter", 3, rows.slice(20, 30));
    await jump("1", "Escape", 3, rows.slice(20, 30));
    await jump("", "Enter", 3, rows.slice(20, 30));
    await jump("-3", "Tab", 1, first);
    await jump("0", "Enter", 1, first);
    const count = Number(
      (await currentPage.innerText()).split(" / ")[1]?.replaceAll(",", ""),
    );

    const last = db
      .prepare(
        "SELECT request_ts, question_name, client_name, question_type, response_type FROM log_entries ORDER BY request_ts LIMIT 10",
      )
      .all()
      .reverse()
      .map(toRow);
    const total = sample("all").count;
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

  async function matrix(mode: Search) {
    let previous = "All Reasons";
    let size = "10";
    async function visit(reason: string, type: string) {
      const action = filterCase(mode, reason, type);
      const group = sample(mode, reason, type);
      const change = reason !== previous;
      const picker = change ? "Filter by reason" : "Filter by record type";
      const choice = change ? reason : type;
      async function apply(step: ReturnType<typeof logPages>[number]) {
        const entry = cases.get(action + step.suffix);
        ok(entry, `Unknown filter case ${action}`);
        if (step.skip) {
          entry.reason = step.skip;
          return;
        }
        entry.status = "failed";
        entry.reason = undefined;
        const name = step.baseline ? action : entry.name;
        const expected = group.page(step.start, step.end);
        if (step.page > 1) {
          await jump(
            String(step.page),
            "Enter",
            step.page,
            expected,
            name,
            step.pages,
          );
        } else if (size === step.size) {
          await select(picker, choice, expected, name, step.pages);
        } else {
          await select("Rows per page", step.size, expected, name, step.pages);
          ({ size } = step);
        }
        entry.status = "passed";
      }

      for (const step of logPages(group.count, exhaustive, size)) {
        // biome-ignore lint/performance/noAwaitInLoops: Each action depends on the active page and size.
        await apply(step);
      }
      previous = reason;
    }
    for (const { reason, type } of combinations.slice(1)) {
      // biome-ignore lint/performance/noAwaitInLoops: Each pair changes one filter from the previous pair.
      await visit(reason, type);
    }
    const beforeReset = sample(mode, previous);
    await select(
      "Filter by record type",
      "All Types",
      beforeReset.page(0, Math.min(Number(size), beforeReset.count)),
    );
    await visit("All Reasons", "All Types");
  }

  async function checkChangedSearch() {
    await using pending = await holdSearch(page, "blocked");
    const [old] = await Promise.all([
      page.waitForRequest(
        (request) => pending.pattern(new URL(request.url())),
        {
          timeout: 15_000,
        },
      ),
      filter.fill("blocked"),
    ]);
    await suggest(
      "replace pending search",
      () => filter.fill("client-40"),
      "client-40",
      "client-40",
    );
    pending.release();
    await old.response();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(
      page.getByRole("option").filter({ hasText: "client-40" }),
    ).toHaveCount(2);
    await expect(
      page.getByRole("option").filter({ hasText: "blocked.test" }),
    ).toHaveCount(0);
    await filter.clear();
    await filter.press("Escape");
  }
  await checkChangedSearch();
  await matrix("all");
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
    const results = () => show(expected.slice(0, 10));
    if (label === "domain" || label === "client") {
      await highlightOption(filter, item);
      await measure(label, () => filter.press("Enter"), results, "keydown");
      await filter.click();
      const selected = item.and(page.getByRole("option", { selected: true }));
      await measure(
        `reselect ${label}`,
        () => selected.click({ timeout: 5000 }),
        async () => {
          await expect(filter).toHaveValue(value);
          await expect(filter).toHaveAttribute("aria-expanded", "false");
          await results();
        },
      );
    } else {
      await measure(label, () => item.click(), results);
    }
    if (label === "domain" || label === "client" || label === "contains") {
      await matrix(label);
    }
    await measure(
      "clear log filter",
      () => logs.getByLabel("Clear filter").click(),
      () => show(first),
    );
    await page.keyboard.press("Escape");
  }
  await search("domain", domain, sample("domain").page());
  await search("client", client, sample("client").page());
  await search("contains", contains, sample("contains").page());
  await search("contains no matches", "no-match.invalid", []);

  for (const term of [
    "%",
    "_",
    "!",
    "漢字",
    "🌐",
    "192.0.2.1",
    "2001:db8::1",
    "bücher.invalid",
    "example.test.",
    "two..dots",
    `${"a".repeat(63)}.invalid`,
    "b".repeat(254),
  ]) {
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
