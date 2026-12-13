import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { DemoServerCount } from "../../src/demo/config.ts";
import {
  DEMO_SERVER_COUNTS,
  DEMO_SERVICES,
  demoServers,
} from "../../src/demo/config.ts";
import { controls, visible } from "./browser.ts";
import { checkTargets } from "./controls.ts";
import { commandFailure, queryFailure } from "./demo-outage.ts";
import { liveQueries, queries } from "./fixture.js";
import { selectors } from "./matrix.ts";
import { withNotices } from "./recovery.ts";

const demoRankings = {
  All: [
    "connectivitycheck.gstatic.com",
    "842",
    "api.github.com",
    "613",
    "registry.npmjs.org",
    "487",
    "home-assistant.io",
    "321",
    "time.cloudflare.com",
    "284",
  ],
  Blocked: [
    "telemetry.microsoft.com",
    "312",
    "ads.google.com",
    "268",
    "graph.facebook.com",
    "194",
    "tracking.example.com",
    "143",
    "metrics.example.net",
    "97",
  ],
  clients: [
    "living-room",
    "3.2K",
    "nas",
    "2.7K",
    "laptop",
    "2.4K",
    "home-assistant",
    "2.0K",
    "phone",
    "1.5K",
  ],
};
const availableStatus = /^(?:Enabled|Disabled|Mixed)$/u;

export async function checkDemo(
  page: Page,
  setApiEnabled: (enabled: boolean) => void,
) {
  const { button, card, measure } = controls(page);
  const services = button("Demo services");
  await button("Expand demo configuration").click();
  await services.press("Enter");
  const picker = page.getByLabel("Servers", { exact: true });
  const targets = button("Choose Query targets");
  const listed = button("View listed domains by server");

  async function setCount(count: DemoServerCount) {
    await picker.click();
    const label = count === 1 ? "1 server" : `${count} servers`;
    await measure(
      `demo / ${label}`,
      () => page.getByRole("option", { name: label, exact: true }).click(),
      async () => {
        await expect(picker).toHaveText(label);
        await expect(targets).toHaveCount(count === 1 ? 0 : 1);
        await expect(listed).toHaveCount(count === 1 ? 0 : 1);
        await (count === 1
          ? page
              .getByRole("button", { name: "Showing:" })
              .waitFor({ state: "detached" })
          : button("Showing: All servers")
              .filter({ hasText: `${count}/${count} online` })
              .waitFor());
      },
    );
    return label;
  }

  async function checkFallbackLists(count: DemoServerCount, api: boolean) {
    await page.keyboard.press("Escape");
    await expect(services).toBeFocused();
    const list = card("Top Domains").filter({ hasNot: card("Top Clients") });
    const clients = card("Top Clients").filter({ hasNot: card("Top Domains") });
    const server = page.getByLabel("Top lists server", { exact: true });
    await expect(server).toHaveCount(count === 1 ? 0 : 1);
    async function select(name: string) {
      const label = `demo / ${count} / API ${api} / ${name}`;
      if (count > 1) {
        const option = page.getByRole("option", { name, exact: true });
        const selected = async () => {
          await expect(server).toHaveText(name);
          await expect(server).toBeFocused();
        };
        await server.press("Enter");
        await measure(
          `${label} / server`,
          () => option.press("Enter"),
          selected,
          "keydown",
        );
        if (count === 10 && api) {
          await server.press("Enter");
          const current = page.getByRole("option", {
            name,
            exact: true,
            selected: true,
          });
          await measure(
            `${label} / reselect`,
            () => current.press("Enter"),
            selected,
            "keydown",
          );
        }
      }
      for (const [tab, description] of [
        ["Blocked", "Most frequently blocked domains"],
        ["All", "Most frequently queried domains"],
      ] as const) {
        // biome-ignore lint/performance/noAwaitInLoops: Both tabs update the same list.
        await measure(
          `${label} / ${tab}`,
          () =>
            list.getByRole("button", { name: tab, exact: true }).press("Space"),
          () =>
            Promise.all([
              list.getByText(description, { exact: true }).waitFor(),
              expect(
                list.locator('[data-slot="card-content"] span'),
              ).toHaveText(demoRankings[tab]),
              expect(
                clients.locator('[data-slot="card-content"] span'),
              ).toHaveText(demoRankings.clients),
            ]),
          "keydown",
        );
      }
    }
    for (const { name } of demoServers(count)) {
      // biome-ignore lint/performance/noAwaitInLoops: The selector displays one server at a time.
      await select(name);
    }
    await services.press("Enter");
    if (count === 10 && api) {
      await checkServerReset();
    }

    async function checkServerReset() {
      await setCount(1);
      await expect(server).toHaveCount(0);
      await expect(list.locator('[data-slot="card-content"] span')).toHaveText(
        demoRankings.All,
      );
      await setCount(2);
      await expect(server).toHaveText("Home");
      await services.click();
      await targets.click();
      const selected = page
        .getByRole("group", { name: "Query targets" })
        .getByRole("switch", { checked: true });
      await expect(selected).toHaveCount(2);
      await targets.click();
      await expect(selected).toHaveCount(0);
      await listed.click();
      const dialog = page.getByRole("dialog", {
        name: "Listed domains by server",
      });
      await expect(dialog).toBeVisible();
      await listed.click();
      await expect(dialog).toBeHidden();
      await services.click();
      await setCount(count);
    }
  }
  async function checkCount(count: DemoServerCount) {
    const outage =
      "Unreachable: " +
      demoServers(count)
        .map((server) => server.name)
        .join(", ");
    const badge = page
      .getByLabel("Blocking Status", { exact: true })
      .locator('[data-slot="badge"]');
    const label = await setCount(count);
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
        () => toggle.press("Space"),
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
        "keydown",
      );
      setApiEnabled(Boolean(api));
      if (statistics && !logs) {
        await checkFallbackLists(count, Boolean(api));
      }
    }
    await flip(0);
    if (count === 1) {
      await page.keyboard.press("Escape");
      const toast = page.locator('[data-sonner-toast][data-type="error"]');
      await withNotices([commandFailure], () =>
        measure(
          "demo / offline cache flush",
          () => button("Clear DNS Cache").click(),
          () => expect(toast).toHaveText(commandFailure),
        ),
      );
      await page.getByLabel("Domain to query").fill("example.test");
      await withNotices([queryFailure], () =>
        measure(
          "demo / offline lookup",
          () => button("Query").click(),
          () =>
            expect(toast.filter({ hasText: "Query failed" })).toHaveText(
              queryFailure,
            ),
        ),
      );
      await services.click();
      await flip(0);
      await page.keyboard.press("Escape");
      await measure(
        "demo / retry after restoring API",
        () => button("Retry").click(),
        () =>
          expect(
            page.getByText("93.184.216.34", { exact: true }),
          ).toBeVisible(),
      );
      await services.click();
      await flip(0);
    }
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
  await checkTargets(
    page,
    measure,
    demoServers(10).map((server) => server.name),
    selectors,
  );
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
  const domains = table.locator("tbody tr td:nth-child(3)");
  const latest = domains.first();
  const logs = page.getByRole("region", { name: "Query Logs" });
  const auto = logs.getByRole("switch", { name: "Auto" });
  await auto.uncheck();
  await expect(latest).toHaveText(queries.at(-1) ?? "");
  await measure(
    "browse older logs",
    () => logs.getByLabel("Next page").click(),
    () => expect(domains).toHaveText(queries.toReversed().slice(10, 20)),
  );
  const [manualQuery, autoQuery] = liveQueries;
  if (!(manualQuery && autoQuery)) {
    throw new Error("Missing live fixture names");
  }
  const domain = page.getByLabel("Domain to query");
  await domain.fill(manualQuery);
  await measure(
    "live DNS answer",
    () => button("Query").click(),
    () => visible(page.getByLabel("DNS query results").getByText("192.0.2.1")),
  );
  await expect(domains).toHaveText(queries.toReversed().slice(10, 20));
  const after = [manualQuery, ...queries.toReversed()];
  await expect
    .poll(async () => {
      await button("Refresh").click();
      return domains.allTextContents();
    })
    .toEqual(after.slice(10, 20));
  await expect(logs.locator('[aria-current="page"]')).toHaveText("2 / 4");
  await measure(
    "return to new logs",
    () => logs.getByLabel("Previous page").click(),
    () => expect(logs.locator('[aria-current="page"]')).toHaveText("1 / 4"),
  );
  await expect
    .poll(async () => {
      await button("Refresh").click();
      return latest.textContent();
    })
    .toBe(manualQuery);
  await expect(
    table.locator("tbody tr").nth(1).locator("td").nth(2),
  ).toHaveText(queries.at(-1) ?? "");

  await auto.check();
  await domain.fill(autoQuery);
  await page.getByRole("combobox", { name: "DNS record type" }).click();
  await page.getByRole("option", { name: "AAAA", exact: true }).click();
  await measure(
    "DNS answer with Auto enabled",
    () => button("Query").click(),
    async () => {
      await visible(
        page.getByLabel("DNS query results").getByText("2001:db8::1"),
      );
    },
  );
  await expect(domains).toHaveText([autoQuery, ...after].slice(0, 10), {
    timeout: 45_000,
  });
}
