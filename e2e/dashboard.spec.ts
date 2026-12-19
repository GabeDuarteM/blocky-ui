import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { getQueryLogs } from "./query-logs";
import { closePopup, configureDemo } from "./visual-support";

const autoEnablePattern = /Auto-enables in/u;
const darkClassPattern = /\bdark\b/u;

async function queryLogs(page: Page) {
  const logs = getQueryLogs(page);
  await logs.region
    .getByRole("switch", { name: "Auto", exact: true })
    .uncheck();
  await expect(logs.entries).toHaveAttribute("aria-busy", "false");
  return logs;
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "> BlockyUI" })).toBeVisible();
});

test("blocking changes survive a page reload", async ({ page }) => {
  const status = page.getByRole("region", { name: "Blocking Status" });
  await expect(status.getByText("Enabled", { exact: true })).toBeVisible();
  await status.getByRole("button", { name: "5 minutes", exact: true }).click();
  await expect(status.getByText("Disabled", { exact: true })).toBeVisible();
  await expect(status.getByText(autoEnablePattern)).toBeVisible();

  await page.reload();
  await expect(status.getByText("Disabled", { exact: true })).toBeVisible();
  await status.getByRole("button", { name: "Enable", exact: true }).click();
  await expect(status.getByText("Enabled", { exact: true })).toBeVisible();
  await expect(status.getByText(autoEnablePattern)).toHaveCount(0);
});

async function pickTheme(page: Page, name: "Light" | "Dark" | "System") {
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
}

test("theme choice overrides the OS and survives a reload", async ({
  page,
}) => {
  const html = page.locator("html");
  await expect(html).toHaveClass(darkClassPattern);

  await pickTheme(page, "Light");
  await expect(html).not.toHaveClass(darkClassPattern);
  await page.reload();
  await expect(html).not.toHaveClass(darkClassPattern);

  await pickTheme(page, "System");
  await expect(html).toHaveClass(darkClassPattern);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html).not.toHaveClass(darkClassPattern);
});

test("another tab updates both the dashboard and the checked theme", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  const html = page.locator("html");
  await expect(html).not.toHaveClass(darkClassPattern);
  await page.getByRole("button", { name: "Theme", exact: true }).click();

  const other = await context.newPage();
  await other.goto("/");
  await pickTheme(other, "Dark");
  await expect(html).toHaveClass(darkClassPattern);
  await expect(page.getByRole("menuitemradio", { name: "Dark" })).toBeChecked();

  await pickTheme(other, "System");
  await expect(html).not.toHaveClass(darkClassPattern);
  await expect(
    page.getByRole("menuitemradio", { name: "System" }),
  ).toBeChecked();
});

test("DNS queries run only on selected servers", async ({ page }) => {
  await configureDemo(page);

  await page.getByRole("button", { name: "Choose Query targets" }).click();
  await page.getByRole("switch", { name: "Query targets: Office" }).uncheck();
  await closePopup(page.getByRole("button", { name: "Choose Query targets" }));
  await page
    .getByRole("textbox", { name: "Domain to query" })
    .fill("example.com");
  await page.getByRole("button", { name: "Query", exact: true }).click();

  const results = page.getByRole("region", { name: "DNS query results" });
  await Promise.all(
    ["Home", "Backup"].map(async (name) => {
      const result = results.getByRole("region", {
        name: `Query result for ${name}`,
      });
      await expect(result.getByText("RESOLVED", { exact: true })).toBeVisible();
      await expect(
        result.getByText("93.184.216.34", { exact: true }),
      ).toBeVisible();
    }),
  );
  await expect(
    results.getByRole("region", { name: "Query result for Office" }),
  ).toHaveCount(0);
});

test("query log pagination changes rows and page size", async ({ page }) => {
  const { region: logs, entries, rows } = await queryLogs(page);
  const firstPage = await rows.allTextContents();
  const firstRow = await rows.first().innerText();
  await expect(rows).toHaveCount(10);
  await expect(
    logs.getByRole("button", { name: "Previous page" }),
  ).toBeDisabled();

  await logs.getByRole("button", { name: "Next page" }).click();
  await expect(entries).toHaveAttribute("aria-busy", "false");
  await expect(rows).not.toHaveText(firstPage);
  await logs.getByRole("button", { name: "Previous page" }).click();
  await expect(rows).toHaveText(firstPage);

  await logs.getByRole("combobox", { name: "Rows per page" }).click();
  await page.getByRole("option", { name: "20", exact: true }).click();
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toHaveText(firstRow, { useInnerText: true });
});

test("domain suggestions filter the query log and can be cleared", async ({
  page,
}) => {
  const { region: logs, rows } = await queryLogs(page);
  const originalRows = await rows.allTextContents();
  const domain = "google.com";
  await logs.getByRole("combobox", { name: "Filter query logs" }).fill(domain);
  await page
    .getByRole("option")
    .filter({ has: page.getByText(domain, { exact: true }) })
    .click();
  await expect(
    rows.filter({ has: page.getByText(domain, { exact: true }) }),
  ).toHaveCount(10);

  await logs.getByRole("button", { name: "Clear filter" }).click();
  await page.keyboard.press("Escape");
  await expect(
    logs.getByRole("combobox", { name: "Filter query logs" }),
  ).toHaveValue("");
  await expect(rows).toHaveText(originalRows);
});
