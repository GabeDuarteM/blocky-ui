import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { BLOCKY_DNS_RECORD_TYPES } from "../../src/lib/constants.ts";
import type { Measure } from "./browser.ts";
import { samples } from "./browser.ts";
import { queries } from "./fixture.js";
import { checkKeyboard } from "./keyboard.ts";
import type { selectors } from "./matrix.ts";
import { expectEffects, readProxy, reset, whileHeld } from "./proxy-client.ts";
import { blocking, checkRetries } from "./recovery.ts";

import { checkBlockingReason, checkQueryDetails } from "./usability.ts";

type Picker = (typeof selectors)[number];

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

export async function checkTargets(
  page: Page,
  measure: Measure,
  names: string[],
  labels: readonly Picker[],
) {
  async function checkPicker(label: Picker) {
    const { trigger, group, close } = picker(page, label, measure);
    await trigger.click();
    const checked = group.getByRole("switch", { checked: true });
    await expect(checked).toHaveCount(names.length);
    async function toggle(name: string, selected: boolean) {
      const option = group.getByRole("switch", {
        name: `${label}: ${name}`,
        exact: true,
      });
      const summary =
        label === "Showing" ? "All servers" : `All ${names.length} servers`;
      await measure(
        `${label} / ${selected ? "include" : "exclude"} ${name}`,
        () => option.click(),
        () =>
          Promise.all([
            expect(option).toBeChecked({ checked: selected }),
            expect(checked).toHaveCount(
              selected ? names.length : names.length - 1,
            ),
            expect(trigger).toContainText(
              selected ? summary : `${names.length - 1} servers`,
            ),
          ]),
      );
    }
    for (const name of names) {
      // biome-ignore lint/performance/noAwaitInLoops: Restore each target before changing another.
      await toggle(name, false);
      await toggle(name, true);
    }
    await close();
  }
  for (const label of labels) {
    // biome-ignore lint/performance/noAwaitInLoops: Opening a picker closes the previous one.
    await checkPicker(label);
  }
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
  await checkKeyboard(page);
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
    await checkQueryDetails(page, measure, "Primary");
  } else {
    await checkBlockingReason(page, measure);
  }
  await view.choose("All servers", () => showing("All servers"));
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
  await whileHeld(
    "holdCache",
    () => clear.press("Enter"),
    async () => {
      await expect(clear).toBeDisabled();
      await expect(reload).toBeDisabled();
      const status = page.getByRole("region", { name: "Blocking Status" });
      await measure(
        "Disable while clearing cache",
        () => button(page, "Disable").click(),
        () => status.getByText("Disabled", { exact: true }).waitFor(),
      );
      await expect(clear).toBeDisabled();
      await measure(
        "Enable while clearing cache",
        () => button(page, "Enable on selected servers").click(),
        () => status.getByText("Enabled", { exact: true }).waitFor(),
      );
    },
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
  await whileHeld(
    "holdBlocking",
    () => disable.press("Enter"),
    () =>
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
const extraQueries = [
  ["uppercase and trailing dot", "Qa.Internal.NET."],
  ["IPv4", "192.0.2.1"],
  ["IPv6", "2001:db8::1"],
  ["Unicode", "exámple.internal.net"],
  ["punycode", "xn--bcher-kva.internal.net"],
  ["emoji", "😀.internal.net"],
  ["63 byte label", `${"a".repeat(63)}.internal.net`],
] as const;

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

  async function submit(
    name: string,
    selection: Selection,
    record: keyof typeof answers,
    value: string,
  ) {
    const selected = selection === "All servers" ? servers : [selection];
    await reset();
    await measure(
      name,
      async () => {
        await query.click();
        await expect
          .poll(() => readProxy("/effects"), { intervals: [16] })
          .toHaveLength(selected.length);
      },
      () => result(selection, answers[record]),
    );
    await expectEffects(
      ...selected.map((server) => ({
        server: server.toLowerCase(),
        path: "/api/query",
        body: { query: value, type: record },
        result: 200,
      })),
    );
  }

  async function lookup(record: keyof typeof answers, selection: Selection) {
    await type.click();
    await option(record).click();
    await expect(type).toHaveText(record);
    await submit(
      `DNS ${record} on ${selection}`,
      selection,
      record,
      "qa.internal.net",
    );
  }

  async function allTypes(selection: Selection) {
    for (const record of BLOCKY_DNS_RECORD_TYPES) {
      // biome-ignore lint/performance/noAwaitInLoops: Each query reuses the same form.
      await lookup(record, selection);
    }
  }

  async function edgeCase(name: string, value: string) {
    await domain.fill(value);
    await expect(domain).toHaveValue(value);
    await submit(`DNS A / ${name}`, "All servers", "A", value);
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
  await whileHeld(
    "holdQuery",
    () => domain.press("Enter"),
    () =>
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
  await allTypes("Primary");
  await targets.choose("All servers");
  await targets.choose("Secondary");
  await allTypes("Secondary");
  await targets.choose("All servers");
  await allTypes("All servers");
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
  for (const [name, value] of extraQueries) {
    // biome-ignore lint/performance/noAwaitInLoops: Each submission replaces the previous results.
    await edgeCase(name, value);
  }
}

export async function checkControls(
  page: Page,
  mobile: boolean,
  measure: Measure,
  iteration: number,
): Promise<void> {
  const queriesPerServerPerIteration =
    2 + 2 * BLOCKY_DNS_RECORD_TYPES.length + extraQueries.length;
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

const shortCountdown = /^Auto-enables in 0m 0[123]s$/u;

export async function checkRecovery(page: Page, measure: Measure) {
  await checkRetries(page, measure);
  const targets = picker(page, "Blocking targets", measure);
  const status = page.getByRole("region", { name: "Blocking Status" });
  await targets.choose("Primary");
  await reset("shortTimer");
  await measure(
    "Pause blocking with shortened timer",
    () => button(page, "5 minutes").click(),
    () => status.getByText(shortCountdown).waitFor({ timeout: 5000 }),
  );
  await expectEffects({
    server: "primary",
    path: "/api/blocking/disable?duration=3s",
    result: 200,
  });
  await blocking(false, true);
  await expect
    .poll(() => readProxy("/primary"), { intervals: [25] })
    .toMatchObject({ enabled: true });
  const expiry = performance.now();
  await status
    .getByText("Enabled", { exact: true })
    .waitFor({ timeout: 40_000 });
  await expect(status.getByText("Auto-enables in")).toBeHidden();
  const ms = Math.max(0, Math.round(performance.now() - expiry));
  samples.push({ action: "Blocking status after timer expiry", ms });
  console.error(`Blocking status after timer expiry took ${ms} ms`);
  await targets.choose("All servers");
}
