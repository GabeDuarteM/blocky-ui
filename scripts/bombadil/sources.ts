import { DatabaseSync } from "node:sqlite";
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { controls, timeout } from "./browser.ts";
import { checkTargets } from "./controls.ts";
import { queries } from "./fixture.js";
import { selectors } from "./matrix.ts";

export async function checkSources(page: Page, file: string) {
  const { measure, card } = controls(page);
  const logs = page.getByRole("region", { name: "Query Logs" });
  await logs.getByRole("switch", { name: "Auto" }).uncheck();
  const picker = page.getByRole("button", { name: "Showing:" });
  const primary = "Primary";
  const secondary = "Secondary";
  const third = "Third";
  const selected = new Set([primary, secondary, third]);
  using db = new DatabaseSync(file, { readOnly: true });
  const stored = db
    .prepare(
      "SELECT question_name FROM log_entries ORDER BY request_ts DESC LIMIT 10",
    )
    .all()
    .map((row) => [primary, String(row.question_name)]);
  const live = queries.toReversed().map((domain) => [secondary, domain]);
  const historyCount = Number(
    db.prepare("SELECT count(*) AS total FROM log_entries").get()?.total,
  );

  async function check(pageIndex = 0) {
    const count =
      (selected.has(primary) ? historyCount : 0) +
      (selected.has(secondary) ? live.length : 0);
    const pages = Math.max(1, Math.ceil(count / 10));
    await expect(logs.locator('[aria-current="page"]')).toHaveText(
      `${pageIndex + 1} / ${pages.toLocaleString("en-US")}`,
      { timeout },
    );
    const expected = [...live, ...stored]
      .filter(([server]) => server && selected.has(server))
      .slice(pageIndex * 10, pageIndex * 10 + 10);
    await expect
      .poll(
        () =>
          logs
            .locator("tbody tr")
            .evaluateAll((rows) =>
              rows.map((row) =>
                row.children.length === 1
                  ? [row.textContent?.trim()]
                  : [
                      row.children[0]?.textContent,
                      row.children[3]?.textContent,
                    ],
              ),
            ),
        { timeout },
      )
      .toEqual(expected.length ? expected : [["No results found."]]);
    await expect(
      card("Total Queries").getByText(String(queries.length * selected.size), {
        exact: true,
      }),
    ).toBeVisible();
  }
  await check();
  const next = logs.getByLabel("Next page");
  async function advance(index: number) {
    await measure(
      `Merged logs page ${index + 1}`,
      () => next.click(),
      () => check(index),
    );
  }
  await advance(1);
  await advance(2);
  await advance(3);

  async function toggle(server: string, pageIndex = 0) {
    await picker.click();
    const item = page.getByRole("switch", { name: `Showing: ${server}` });
    if (!selected.delete(server)) {
      selected.add(server);
    }
    await measure(
      `Sources / ${[...selected].join(" + ")}`,
      () => item.click(),
      async () => {
        await expect(item).toBeChecked({ checked: selected.has(server) });
        await check(pageIndex);
      },
    );
    await page.keyboard.press("Escape");
    await expect(picker).toBeFocused();
  }
  await toggle(third);
  await toggle(secondary);
  await toggle(third);
  await toggle(primary);
  await toggle(secondary);
  await toggle(third);
  await toggle(primary);
  await toggle(third, 3);
  await checkTargets(
    page,
    measure,
    [primary, secondary, third],
    selectors.slice(1),
  );
}
