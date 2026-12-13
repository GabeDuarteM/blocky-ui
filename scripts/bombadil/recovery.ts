import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { Measure } from "./browser.ts";
import { expectEffects, readProxy, reset } from "./proxy-client.ts";

export let injectedNotices: readonly string[] = [];

export async function withNotices(
  expected: string[],
  run: () => Promise<void>,
) {
  injectedNotices = expected;
  try {
    await run();
  } finally {
    injectedNotices = [];
  }
}

function retryNotice(title: string, detail: string) {
  return `${title}${detail}Retry`;
}

function dnsFailure(query: string) {
  return retryNotice("Some DNS queries failed", `${query} (A)`);
}

const dnsError = "The server returned an unsupported response.";

function dnsCard(page: Page, name: string, text: string) {
  return expect(
    page
      .getByRole("region", { name: `Query result for ${name}` })
      .getByText(text, { exact: true }),
  ).toBeVisible();
}

function failedToast(page: Page) {
  return page.locator('[data-sonner-toast][data-type="error"]');
}

export async function checkRetries(page: Page, measure: Measure) {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const status = page.getByRole("region", { name: "Blocking Status" });
  const failed = failedToast(page);
  const retry = failed.getByRole("button", { name: "Retry", exact: true });

  const completed = () =>
    expect(page.locator('[data-sonner-toast][data-front="true"]')).toHaveText(
      "Completed on 1 server",
    );

  async function recover(scenario: {
    fault: "http" | "timeout" | "response";
    action: string;
    operation: { path: string; body?: { query: string; type: string } };
    notice: string;
    trigger: string;
    partial?: () => Promise<void>;
    recovered: () => Promise<void>;
  }) {
    const { fault, action, operation, notice } = scenario;
    const dns = fault === "response";
    const primary = { server: "primary", ...operation, result: 200 };
    const secondary = { server: "secondary", ...operation, result: fault };
    const control = button(scenario.trigger);
    await reset(fault);
    async function failure() {
      await expect(failed).toHaveText([notice], { timeout: 10_000 });
      await expect(retry).toBeVisible();
      await scenario.partial?.();
      await expectEffects(primary, secondary);
    }
    await withNotices(dns ? [notice, dnsError] : [notice], async () => {
      if (fault === "timeout") {
        await measure(
          "Partial disable / timeout pending",
          () => control.click(),
          () => expect(control).toBeDisabled(),
        );
        await failure();
      } else {
        await measure(
          `Partial ${action} / ${fault}`,
          () => control.click(),
          failure,
        );
      }
    });
    await measure(
      `Retry ${action} on Secondary`,
      () => (dns ? retry.press("Enter", { timeout: 5000 }) : retry.click()),
      async () => {
        await expect(retry).toBeHidden();
        await scenario.recovered();
        await expectEffects(primary, secondary, { ...secondary, result: 200 });
      },
      dns ? "keydown" : "pointerdown",
    );
  }

  await recover({
    fault: "http",
    action: "clearCache",
    operation: { path: "/api/cache/flush" },
    notice: retryNotice("Some actions failed", "Secondary"),
    trigger: "Clear DNS Cache",
    recovered: completed,
  });
  await recover({
    fault: "timeout",
    action: "disable",
    operation: { path: "/api/blocking/disable?duration=5m" },
    notice: retryNotice(
      "Some servers did not confirm the action",
      "Secondary. Retrying restarts the blocking timer on these servers.",
    ),
    trigger: "5 minutes",
    async partial() {
      await expect(status.getByText("Mixed", { exact: true })).toBeVisible();
      await blocking(false, true);
    },
    async recovered() {
      await completed();
      await expect(status.getByText("Disabled", { exact: true })).toBeVisible();
      await blocking(false, false);
    },
  });
  await measure(
    "Restore blocking after retry",
    () => button("Enable on selected servers").click(),
    () => status.getByText("Enabled", { exact: true }).waitFor(),
  );
  await blocking(true, true);
  const domain = page.getByLabel("Domain to query");
  const first = "first.internal.net";
  await domain.fill(first);
  await reset("response");
  await withNotices([dnsFailure(first), dnsError], () =>
    measure(
      "DNS failure before resubmission",
      () => domain.press("Enter"),
      async () => {
        await expect(failed).toHaveText(dnsFailure(first));
        await dnsCard(page, "Secondary", dnsError);
      },
      "keydown",
    ),
  );
  const query = "retry.internal.net";
  await domain.fill(query);
  await recover({
    fault: "response",
    action: "query",
    operation: { path: "/api/query", body: { query, type: "A" } },
    notice: dnsFailure(query),
    trigger: "Query",
    async partial() {
      await dnsCard(page, "Primary", "192.0.2.1");
      await dnsCard(page, "Secondary", dnsError);
    },
    async recovered() {
      await dnsCard(page, "Primary", "192.0.2.1");
      await dnsCard(page, "Secondary", "192.0.2.1");
      await expect(page.getByLabel("DNS query results")).toHaveAttribute(
        "aria-busy",
        "false",
      );
      await expect(page.getByText(dnsError)).toHaveCount(0);
    },
  });
}

export async function blocking(primary: boolean, secondary: boolean) {
  expect(await readProxy("/primary")).toMatchObject({ enabled: primary });
  expect(await readProxy("/secondary")).toMatchObject({ enabled: secondary });
}

export async function checkMalformedQuery(page: Page, measure: Measure) {
  const domain = page.getByLabel("Domain to query");
  const invalid = page.locator(
    '[aria-label="Domain to query"]:is(:invalid,[aria-invalid="true"])',
  );
  async function reject(name: string, query: string) {
    await domain.fill(query);
    await reset();
    await measure(
      `DNS invalid input: ${name}`,
      () => domain.press("Enter"),
      async () => {
        await expect(invalid).toBeVisible();
        await expect(domain).not.toHaveAccessibleDescription("");
        await expectEffects();
      },
      "keydown",
    );
  }
  async function correct(query: "example.test" | "blocked.test") {
    const answer = query === "blocked.test" ? "0.0.0.0" : "192.0.2.1";
    await domain.fill(query);
    await expect(invalid).toHaveCount(0);
    await reset();
    await measure(
      "Correct malformed DNS input",
      () => domain.press("Enter"),
      async () => {
        await dnsCard(page, "Primary", answer);
        await dnsCard(page, "Secondary", answer);
        await failedToast(page).waitFor({ state: "detached" });
        const operation = {
          path: "/api/query",
          body: { query, type: "A" },
          result: 200,
        };
        await expectEffects(
          { server: "primary", ...operation },
          { server: "secondary", ...operation },
        );
      },
      "keydown",
    );
  }
  await reject("whitespace", "   ");
  await correct("blocked.test");
  await reject("not a domain..", "not a domain..");
  await correct("example.test");
  await reject("64 byte label", `${"a".repeat(64)}.internal.net`);
  await correct("blocked.test");
  await reject("2048 characters", "z".repeat(2048));
  await correct("example.test");
}
