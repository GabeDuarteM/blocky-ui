import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { DemoServerCount } from "../../src/demo/config.ts";
import {
  DEMO_SERVER_COUNTS,
  DEMO_SERVICES,
  demoServers,
} from "../../src/demo/config.ts";
import { controls, visible } from "./browser.ts";
import { queries } from "./fixture.js";

const availableStatus = /^(?:Enabled|Disabled|Mixed)$/u;

export async function checkDemo(
  page: Page,
  setApiEnabled: (enabled: boolean) => void,
) {
  const { button, measure } = controls(page);
  await button("Expand demo configuration").click();
  await button("Demo services").click();
  const picker = page.getByLabel("Servers", { exact: true });
  async function checkCount(count: DemoServerCount) {
    const outage =
      "Unreachable: " +
      demoServers(count)
        .map((server) => server.name)
        .join(", ");
    const badge = page
      .getByLabel("Blocking Status", { exact: true })
      .locator('[data-slot="badge"]');
    await picker.click();
    const label = count === 1 ? "1 server" : `${count} servers`;
    await measure(
      `demo / ${label}`,
      () => page.getByRole("option", { name: label, exact: true }).click(),
      () =>
        Promise.all([
          expect(picker).toHaveText(label),
          count === 1
            ? button("Showing: All servers").waitFor({ state: "detached" })
            : button("Showing: All servers")
                .filter({ hasText: `${count}/${count} online` })
                .waitFor(),
        ]),
    );
    const switches = DEMO_SERVICES.map((service) =>
      page.getByRole("switch", { name: `${service.label} enabled` }),
    );
    async function flip(i: number) {
      const toggle = switches[i];
      if (!toggle) {
        throw new Error("Missing demo option");
      }
      const states = await Promise.all(
        switches.map((control) => control.isChecked()),
      );
      states[i] = !states[i];
      const [api, statistics, logs] = states;
      if (!api) {
        setApiEnabled(false);
      }
      const name =
        DEMO_SERVICES.filter((_, index) => states[index])
          .map((service) => service.label)
          .join(" + ") || "none";
      await measure(
        `demo / ${label} / ${name}`,
        () => toggle.click(),
        () =>
          Promise.all([
            expect(toggle).toBeChecked({ checked: states[i] }),
            visible(
              page.getByText("Total Queries", { exact: true }),
              statistics,
            ),
            visible(page.locator("table[aria-label='Query logs']"), logs),
            visible(button("Filter chart"), logs),
            visible(
              page.getByText("Queries over time", { exact: true }),
              Boolean(logs || statistics),
            ),
            expect(badge).toHaveText(api ? availableStatus : "Unknown", {
              timeout: 15_000,
            }),
            expect(page.getByText(outage, { exact: true })).toBeVisible({
              visible: !api,
              timeout: 15_000,
            }),
          ]),
      );
      setApiEnabled(Boolean(api));
    }
    await flip(0);
    await flip(1);
    await flip(0);
    await flip(2);
    await flip(0);
    await flip(1);
    await flip(0);
    await flip(2);
  }
  for (const count of DEMO_SERVER_COUNTS) {
    // biome-ignore lint/performance/noAwaitInLoops: Each configuration must restore all services before switching servers.
    await checkCount(count);
  }
  await page.keyboard.press("Escape");
  await button("Minimize demo configuration").click();
  await expect(button("Expand demo configuration")).toBeVisible();
}

export async function checkFallback(page: Page) {
  const { card, measure } = controls(page);
  const rankings = card("Top Domains");
  await expect(page.getByLabel("Filter query logs")).toHaveCount(0);
  await expect(page.getByLabel("Filter chart")).toHaveCount(0);
  await expect(
    card("Total Queries").getByText(String(queries.length), { exact: true }),
  ).toBeVisible();
  for (const tab of ["Blocked", "All"]) {
    // biome-ignore lint/performance/noAwaitInLoops: The two tabs share one list.
    await measure(
      `statistics / ${tab}`,
      () => rankings.getByRole("button", { name: tab, exact: true }).click(),
      () =>
        Promise.all([
          visible(rankings.getByText("blocked.test", { exact: true })),
          visible(
            rankings.getByText("example.test", { exact: true }),
            tab === "All",
          ),
        ]),
    );
  }
}

export async function checkLive(page: Page) {
  const { button, measure } = controls(page);
  const table = page.getByRole("table", { name: "Query logs" });
  const latest = table.locator("tbody tr").first().locator("td").nth(2);
  await expect(latest).toHaveText(queries.at(-1) ?? "");
  await page.getByLabel("Domain to query").fill("qa.internal.net");
  await measure(
    "live DNS answer",
    () => button("Query").click(),
    () => visible(page.getByLabel("DNS query results").getByText("192.0.2.1")),
  );
  await expect
    .poll(async () => {
      await button("Refresh").click();
      return latest.textContent();
    })
    .toBe("qa.internal.net");
  await expect(
    table.locator("tbody tr").nth(1).locator("td").nth(2),
  ).toHaveText(queries.at(-1) ?? "");
}
