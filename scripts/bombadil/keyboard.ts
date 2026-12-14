import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";

export async function highlightOption(input: Locator, option: Locator) {
  const index = await option.evaluate((item) =>
    Array.from(
      item.closest('[role="listbox"]')?.querySelectorAll('[role="option"]') ??
        [],
    ).indexOf(item),
  );
  expect(index).toBeGreaterThanOrEqual(0);
  await input.press("Home");
  for (let step = 0; step < index; step += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: Each key advances the active suggestion.
    await input.press("ArrowDown");
  }
}

export async function checkKeyboard(page: Page) {
  const focus = () => page.evaluate(() => document.dashboardFocus());
  const { names } = await focus();
  await expect(page.locator("body")).toBeFocused();
  async function traverse(key: string, expected: number[]) {
    const remaining = new Set(expected);
    const visited: number[] = [];
    for (let step = 0; remaining.size && step < names.length * 2; step += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: Each key moves focus from the previous control.
      await page.keyboard.press(key);
      const { current, end } = await focus();
      if (end) {
        break;
      }
      if (current >= 0) {
        visited.push(current);
        remaining.delete(current);
      }
    }
    expect(
      Array.from(remaining, (index) => names[index]),
      `Controls skipped by ${key}`,
    ).toEqual([]);
    return visited;
  }
  const forward = await traverse("Tab", [...names.keys()]);
  const reverse = forward.slice(0, -1).reverse();
  expect(await traverse("Shift+Tab", reverse)).toEqual(reverse);
}
