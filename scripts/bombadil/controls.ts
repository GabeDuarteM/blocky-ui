import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { Measure } from "./browser.ts";
import { queries } from "./fixture.js";

type Picker =
  "Showing" | "Blocking targets" | "Operation targets" | "Query targets";
const servers = ["Primary", "Secondary"] as const;

type Server = (typeof servers)[number];
type Selection = Server | "All servers";

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

function picker(page: Page, label: Picker, measure: Measure) {
  const trigger =
    label === "Showing"
      ? page.getByRole("button", { name: "Showing:" })
      : button(page, `Choose ${label}`);
  const group = page.getByRole("group", { name: label });
  const search = page.getByRole("textbox", { name: `Search ${label}` });
  const toggle = (name: Server) =>
    group.getByRole("switch", { name: `${label}: ${name}` });

  async function close() {
    await page.keyboard.press("Escape");
    await expect(group).toBeHidden();
    await expect(trigger).toBeFocused();
  }

  async function checkSearch() {
    await trigger.press("Enter");
    await expect(search).toBeFocused();
    await expect(group.getByText("Online", { exact: true })).toHaveCount(2);
    await search.fill("RiMa");
    await expect(toggle("Primary")).toBeChecked();
    await expect(toggle("Secondary")).toBeHidden();
    await measure(
      `Search ${label} with no matches`,
      () => search.fill("missing"),
      () => group.getByText("No matching servers").waitFor(),
      "input",
    );
    await expect(group.getByRole("switch")).toHaveCount(0);
    await search.clear();
    await expect(group.getByRole("switch", { checked: true })).toHaveCount(2);
    await search.press("Tab");
    await expect(toggle("Primary")).toBeFocused();
    await page.keyboard.press("Space");
    await expect(toggle("Secondary")).toBeDisabled();
    await page.keyboard.press("Space");
    await expect(toggle("Secondary")).toBeEnabled();
    await search.fill("secondary");
    await close();
  }

  async function choose(selection: Selection, ready?: () => Promise<unknown>) {
    await trigger.click();
    await expect(search).toHaveValue("");
    const all = selection === "All servers";
    const change = all
      ? group.getByRole("switch", { checked: false })
      : toggle(selection === "Primary" ? "Secondary" : "Primary");
    await measure(
      `${label}: ${selection}`,
      () => change.click(),
      async () => {
        await expect(group.getByRole("switch", { checked: true })).toHaveCount(
          all ? 2 : 1,
        );
        await ready?.();
      },
    );
    await Promise.all(
      servers.map((name) =>
        Promise.all([
          expect(toggle(name)).toBeChecked({
            checked: all || selection === name,
          }),
          expect(toggle(name)).toBeEnabled({ enabled: selection !== name }),
        ]),
      ),
    );
    const summary = label === "Showing" ? "All servers" : "All 2 servers";
    await expect(trigger).toContainText(all ? summary : "1 server");
    if (label !== "Showing") {
      await trigger
        .getByText(all ? servers.join(", ") : selection, { exact: true })
        .waitFor();
    }
    await close();
  }

  return { checkSearch, choose, trigger, group, close };
}

function totalQueries(page: Page, count: number) {
  return page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByText("Total Queries", { exact: true }) })
    .getByText(String(count), { exact: true })
    .waitFor();
}

async function checkView(
  page: Page,
  mobile: boolean,
  measure: Measure,
  seededPerServer: number,
) {
  const view = picker(page, "Showing", measure);
  const entries = page.getByRole(mobile ? "list" : "rowgroup", {
    name: "Query log entries",
  });
  const rows = mobile
    ? entries.locator("summary")
    : entries.getByRole("cell", { name: "Primary", exact: true });
  const inventory = button(page, "View listed domains by server");

  function showing(selection: Selection) {
    const all = selection === "All servers";
    return Promise.all([
      totalQueries(page, seededPerServer * (all ? servers.length : 1)),
      inventory.waitFor({ state: all ? "visible" : "hidden" }),
      selection === "Secondary"
        ? entries.getByText("No results found.", { exact: true }).waitFor()
        : rows.nth(9).waitFor(),
    ]);
  }
  await showing("All servers");
  await expect(view.trigger).toContainText("2/2 online");
  await inventory.click();
  const dialog = page.getByRole("dialog", { name: "Listed domains by server" });
  await Promise.all(
    servers.map((name) =>
      expect(dialog.getByRole("row", { name }).getByRole("cell")).toHaveText([
        name,
        "1",
        "0",
        "1",
      ]),
    ),
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await view.checkSearch();
  await view.choose("Secondary", () => showing("Secondary"));
  await expect(rows).toHaveCount(0);
  await view.choose("All servers", () => showing("All servers"));
  await view.choose("Primary", () => showing("Primary"));
  if (mobile) {
    const row = entries.getByRole("listitem").first();
    await row.locator("summary").click();
    await row.getByText("Primary", { exact: true }).waitFor();
    await row.locator("summary").click();
    await row
      .getByText("Primary", { exact: true })
      .waitFor({ state: "hidden" });
  }
  await view.choose("All servers", () => showing("All servers"));
}

async function pressWhilePending(
  page: Page,
  procedure: "command" | "query",
  control: Locator,
  check: () => Promise<unknown>,
) {
  const gate = Promise.withResolvers<void>();
  await page.route(
    `**/api/trpc/servers.${procedure}*`,
    async (route) => {
      await gate.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await control.press("Enter");
    await check();
  } finally {
    gate.resolve();
  }
}

async function checkOperations(page: Page, measure: Measure) {
  const targets = picker(page, "Operation targets", measure);
  const clear = button(page, "Clear DNS Cache");
  const reload = button(page, "Reload Allow/Denylists");
  const toast = page.locator('[data-sonner-toast][data-front="true"]');
  const completed = (count: 1 | 2) =>
    toast
      .getByText(
        count === 1 ? "Completed on 1 server" : "Completed on 2 servers",
        { exact: true },
      )
      .waitFor();
  await targets.checkSearch();
  await targets.choose("Primary");
  await pressWhilePending(page, "command", clear, () =>
    Promise.all([expect(clear).toBeDisabled(), expect(reload).toBeDisabled()]),
  );
  await completed(1);
  await expect(clear).toBeEnabled();
  await expect(reload).toBeEnabled();
  await targets.choose("All servers");
  await measure(
    "Reload Allow/Denylists on both",
    () => reload.click(),
    () => completed(2),
  );
  await targets.choose("Secondary");
  await measure(
    "Reload Allow/Denylists on Secondary",
    () => reload.click(),
    () => completed(1),
  );
  await targets.choose("All servers");
  await measure(
    "Clear DNS Cache on both",
    () => clear.click(),
    () => completed(2),
  );
}

async function checkBlocking(page: Page, measure: Measure) {
  const targets = picker(page, "Blocking targets", measure);
  const status = page.getByRole("region", { name: "Blocking Status" });
  const countdown = status.getByText("Auto-enables in");
  const state = (name: string) =>
    status.getByText(name, { exact: true }).waitFor();

  async function pause(minutes: 5 | 15 | 30) {
    const label = `${minutes} minutes`;
    await measure(
      `Pause blocking for ${label}`,
      () => button(page, label).click(),
      () =>
        Promise.all([
          state("Disabled"),
          expect(countdown).toHaveText(
            new RegExp(
              `^Auto-enables in (${minutes}m 00|${minutes - 1}m [0-5]\\d)s$`,
              "u",
            ),
          ),
        ]),
    );
    await expect(button(page, "Disable")).toBeHidden();
  }

  async function enable(all = false) {
    const action = all ? "Enable on selected servers" : "Enable";
    await measure(
      action,
      () => button(page, action).click(),
      () => state("Enabled"),
    );
    await expect(countdown).toBeHidden();
    await expect(button(page, action)).toBeHidden();
  }

  async function mixed(off: Server, label: string) {
    await targets.choose("All servers", () => state("Mixed"));
    await expect(countdown).toBeHidden();
    await expect(button(page, "Enable on selected servers")).toBeEnabled();
    await expect(button(page, "Disable")).toBeEnabled();
    await targets.trigger.click();
    await Promise.all(
      servers.map((name) =>
        expect(
          targets.group.locator("label").filter({ hasText: name }),
        ).toContainText(name === off ? label : "Blocking on"),
      ),
    );
    await targets.close();
  }

  await state("Enabled");
  await targets.checkSearch();
  await targets.choose("Primary");
  await pause(5);
  await mixed("Primary", "Off · 5m");
  await enable(true);
  await targets.choose("Secondary");
  await pause(15);
  await enable();
  await pause(30);
  await enable();
  const disable = button(page, "Disable");
  await pressWhilePending(page, "command", disable, () =>
    Promise.all(
      ["5 minutes", "15 minutes", "30 minutes", "Disable"].map((name) =>
        expect(button(page, name)).toBeDisabled(),
      ),
    ),
  );
  await state("Disabled");
  await expect(countdown).toBeHidden();
  await mixed("Secondary", "Blocking off");
  await measure(
    "Disable on both from mixed",
    () => disable.click(),
    () => state("Disabled"),
  );
  await expect(countdown).toBeHidden();
  await enable(true);
}

const answers = {
  A: "192.0.2.1",
  AAAA: "2001:db8::1",
  CNAME: "alias.qa.test.",
  MX: /\bMX\s+10 mail\.qa\.test\.$/u,
  TXT: /\bTXT\s+"sample"$/u,
};

async function checkDns(page: Page, measure: Measure) {
  const targets = picker(page, "Query targets", measure);
  const domain = page.getByRole("textbox", { name: "Domain to query" });
  const type = page.getByRole("combobox", { name: "DNS record type" });
  const option = (name: keyof typeof answers) =>
    page.getByRole("option", { name, exact: true });
  const query = button(page, "Query");
  const results = page.getByRole("region", { name: "DNS query results" });

  async function result(selection: Selection, answer: string | RegExp) {
    const expected = selection === "All servers" ? servers : [selection];
    await Promise.all(
      expected.map((name) => {
        const card = results.getByRole("region", {
          name: `Query result for ${name}`,
        });
        return Promise.all([
          card.getByText(answer, { exact: true }).waitFor(),
          card.getByText("NOERROR / 1 answer", { exact: true }).waitFor(),
        ]);
      }),
    );
    await expect(results.getByRole("region")).toHaveCount(expected.length);
    await expect(results).toHaveAttribute("aria-busy", "false");
    await expect(query).toBeEnabled();
  }

  async function lookup(record: keyof typeof answers, selection: Selection) {
    await type.click();
    await option(record).click();
    await expect(type).toHaveText(record);
    await measure(
      `DNS ${record} on ${selection}`,
      () => query.click(),
      () => result(selection, answers[record]),
    );
  }

  await targets.checkSearch();
  await expect(type).toHaveText("A");
  await type.press("Enter");
  await expect(page.getByRole("option")).toHaveText(Object.keys(answers));
  await expect(option("A")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(option("AAAA")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(type).toHaveText("A");
  await expect(domain).toHaveValue("");
  await domain.press("Enter");
  await expect(results).toBeHidden();

  await domain.fill("example.test");
  await pressWhilePending(page, "query", domain, () =>
    Promise.all([
      expect(query).toBeDisabled(),
      expect(results).toHaveAttribute("aria-busy", "true"),
      expect(results.getByRole("region")).toHaveCount(2),
    ]),
  );
  await result("All servers", answers.A);
  await expect(results.getByText("CUSTOMDNS", { exact: true })).toHaveCount(2);

  await domain.fill("blocked.test");
  await measure(
    "DNS blocked A",
    () => domain.press("Enter"),
    () => result("All servers", "0.0.0.0"),
    "keydown",
  );
  await expect(results.getByText("BLOCKED", { exact: true })).toHaveCount(2);
  await expect(results.getByText("ads", { exact: true })).toHaveCount(2);

  await domain.fill("qa.internal.net");
  await targets.choose("Primary");
  await lookup("A", "Primary");
  await targets.choose("All servers");
  await targets.choose("Secondary");
  await lookup("AAAA", "Secondary");
  await targets.choose("All servers");
  await lookup("CNAME", "All servers");
  await lookup("MX", "All servers");
  await lookup("TXT", "All servers");
  await results.press("End");
  await expect(
    results
      .getByRole("region", { name: "Query result for Secondary" })
      .getByText(answers.TXT),
  ).toBeInViewport();
  await type.press("Enter");
  await expect(option("TXT")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(option("A")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(type).toHaveText("A");
  await domain.clear();
  await query.click();
  await expect(domain).toHaveValue("");
  await result("All servers", answers.TXT);
}

export async function checkControls(
  page: Page,
  mobile: boolean,
  measure: Measure,
  iteration: number,
): Promise<void> {
  const queriesPerServerPerIteration = 6;
  const seededPerServer =
    queries.length + queriesPerServerPerIteration * iteration;
  await checkView(page, mobile, measure, seededPerServer);
  await checkOperations(page, measure);
  await checkDns(page, measure);
  await checkBlocking(page, measure);
  await totalQueries(
    page,
    (seededPerServer + queriesPerServerPerIteration) * servers.length,
  );
}

export async function checkMalformedQuery(page: Page, measure: Measure) {
  const domain = page.getByLabel("Domain to query");
  const invalid = "not a domain..";
  await domain.fill(invalid);
  await measure(
    `DNS invalid input: ${invalid}`,
    () => domain.press("Enter"),
    () =>
      page.waitForFunction(
        () => {
          const input = document.querySelector<HTMLInputElement>(
            '[aria-label="Domain to query"]',
          );
          const results = document.querySelector(
            '[aria-label="DNS query results"][aria-busy="false"]',
          );
          return (
            input?.matches(':invalid,[aria-invalid="true"]') ||
            results?.querySelector("p.text-destructive") ||
            document.querySelector(
              '[role="alert"],[data-sonner-toast][data-type="error"]',
            )
          );
        },
        undefined,
        { timeout: 15_000 },
      ),
    "keydown",
  );
}
