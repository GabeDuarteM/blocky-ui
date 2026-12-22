import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { holdRpc } from "./visual-support";

async function signIn(page: Page, password: string) {
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("the password guards the dashboard and logging out clears its data", async ({
  page,
}) => {
  const logOut = page.getByRole("button", { name: "Log out" });
  const statistics = page.getByText("12 ms avg. response", { exact: true });

  await page.goto("/");
  await expect(page).toHaveURL("/login");
  await signIn(page, "wrong");
  await expect(page.getByText("Wrong password", { exact: true })).toBeVisible();
  await signIn(page, "e2e-password");
  await expect(statistics).toBeVisible();

  await logOut.click();
  await expect(page).toHaveURL("/login");

  // With the API on hold, only data kept from before the logout could show up.
  const release = await holdRpc(page, "/api/trpc/");
  await signIn(page, "e2e-password");
  await expect(logOut).toBeVisible();
  await expect(statistics).toHaveCount(0);
  release();
  await expect(statistics).toBeVisible();
});
