import { writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { chromium } from "@playwright/test";
import {
  controls,
  currentAction,
  samples,
  timeout,
  visible,
} from "./browser.ts";
import { checkControls, checkMalformedQuery } from "./controls.ts";
import { checkDashboard } from "./logs.ts";
import { checkDemo, checkFallback, checkLive } from "./scenarios.ts";
import { busySelector, errorSelector } from "./selectors.ts";
import { checkStatistics } from "./statistics.ts";

process.env.TZ = "UTC";

const [, , url, pass, repeat, file, output] = process.argv;
if (!(url && pass && repeat && output)) {
  throw new Error("Missing browser campaign arguments");
}

async function check(
  page: Page,
  origin: string,
  iteration: number,
  setApiEnabled: (enabled: boolean) => void,
) {
  const { measure } = controls(page);
  if (pass === "scale" && file) {
    await checkDashboard(page, origin, file);
    await checkStatistics(page, file, measure);
    return;
  }
  await measure(
    "page load",
    () => page.goto(origin, { waitUntil: "commit" }),
    () =>
      Promise.all([
        visible(page.getByText("Total Queries", { exact: true })),
        visible(page.getByText("Top Domains", { exact: true })),
        visible(page.getByText("Top Clients", { exact: true })),
        visible(
          page
            .getByLabel("Blocking Status", { exact: true })
            .locator('[data-slot="badge"]'),
        ),
        page.waitForFunction(
          (selector) => !document.querySelector(selector),
          busySelector,
        ),
      ]),
    "navigation",
  );
  switch (pass) {
    case "focused":
      return checkLive(page);
    case "statistics":
      return checkFallback(page);
    case "demo":
      return checkDemo(page, setApiEnabled);
    case "mobile":
    case "desktop":
      await checkControls(page, pass === "mobile", measure, iteration);
      if (iteration + 1 === Number(repeat)) {
        await checkMalformedQuery(page, measure);
      }
      return;
    default:
      throw new Error(`Missing setup or fixture for ${pass}`);
  }
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  channel: process.env.CHROME ? undefined : "chrome",
});
async function runOnce(origin: string, iteration: number) {
  const mobile = pass === "mobile";
  const page = await browser.newPage({
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1440, height: 1000 },
    hasTouch: mobile,
    locale: "en-US",
    timezoneId: "UTC",
  });
  page.setDefaultTimeout(file ? timeout : 15_000);
  let apiEnabled = true;
  const problems = new Set<string>();
  const fail = (message: string) => {
    const detail = `${currentAction}: ${message}`;
    if (!problems.has(detail)) {
      problems.add(detail);
      console.error(detail);
    }
  };
  page.on("pageerror", (error) => fail(error.message));
  page.on("crash", () => fail("Page crashed"));
  page.on("console", (message) => {
    if (message.type() !== "error") {
      return;
    }
    if (
      pass === "demo" &&
      !apiEnabled &&
      message.text().includes("%cservers.blockingStatus%c")
    ) {
      console.error(
        "Demo blocking status unavailable",
        message.text().split("\n")[0],
      );
      return;
    }
    if (
      pass === "demo" &&
      !apiEnabled &&
      message.text().startsWith("Unreachable: ")
    ) {
      return;
    }
    fail(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      fail(`HTTP ${response.status()} on ${new URL(response.url()).pathname}`);
    }
  });
  page.on("requestfailed", (request) => {
    const cause = request.failure()?.errorText;
    if (cause !== "net::ERR_ABORTED") {
      fail(`${cause} on ${new URL(request.url()).pathname}`);
    }
  });
  await page.addInitScript((selector) => {
    let previous = new Set<string>();
    new MutationObserver(() => {
      const notices = document.querySelectorAll<HTMLElement>(selector);
      const current = new Set<string>();
      for (const notice of notices) {
        if (notice.getClientRects().length && notice.textContent.trim()) {
          const text = notice.textContent.trim();
          if (!previous.has(text)) {
            console.error(text);
          }
          current.add(text);
        }
      }
      previous = current;
    }).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  }, errorSelector);
  try {
    await check(page, origin, iteration, (enabled) => {
      apiEnabled = enabled;
    });
    if (problems.size) {
      throw new Error("Dashboard reported errors");
    }
  } catch (error) {
    const base = `${output}/${pass}-failure`;
    writeFileSync(
      `${base}.txt`,
      `Completed ${samples.length} actions. Last action: ${currentAction}\n${Array.from(problems).join("\n")}\n${error instanceof Error ? error.stack : String(error)}\n${await page
        .locator("body")
        .innerText({ timeout: 1500 })
        .catch(() => "")}`,
    );
    await page
      .screenshot({ path: `${base}.png`, fullPage: true, timeout: 5000 })
      .catch(console.error);
    throw error;
  } finally {
    await page.close();
  }
}
try {
  const sessions = pass === "focused" ? 1 : Number(repeat);
  for (let i = 0; i < sessions; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: Sessions share the same running server and blocking state.
    await runOnce(url, i);
  }
} finally {
  console.log(JSON.stringify(samples));
  await browser.close();
}
