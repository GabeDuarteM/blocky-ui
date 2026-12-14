import { writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { chromium, firefox, webkit } from "@playwright/test";
import {
  controls,
  currentAction,
  currentIndex,
  samples,
  timeout,
  visible,
} from "./browser.ts";
import { checkControls, checkRecovery } from "./controls.ts";
import type { ScriptReport } from "./coverage.ts";
import { demoOutage } from "./demo-outage.ts";
import { installInventory } from "./inventory.ts";
import { createLoadingTracker, timingBudgetMs } from "./loading.ts";
import { installLoading } from "./loading-regions.ts";
import { checkDashboard, logCoverage } from "./logs.ts";
import { checkMalformedQuery, injectedNotices } from "./recovery.ts";
import type { Measurements } from "./report.ts";
import { checkDemo, checkFallback, checkLive } from "./scenarios.ts";
import { busySelector, errorSelector } from "./selectors.ts";
import { checkSources } from "./sources.ts";
import { checkStatistics, statisticsCoverage } from "./statistics.ts";
import { statisticsCases } from "./statistics-cases.ts";

declare global {
  interface Window {
    dashboardNotice: (message: string) => Promise<void>;
  }
}
process.env.TZ = "UTC";

const report: ScriptReport = { observations: [], scenarios: [] };
const loading: Measurements["loading"] = [];
const [, , url, pass, repeat, file, output = "", mode] = process.argv;
if (!(url && pass && repeat && output)) {
  throw new Error("Missing browser campaign arguments");
}

const mobile = pass === "mobile" || pass === "scale-mobile";
const exhaustive = mode === "exhaustive";
async function check(
  page: Page,
  origin: string,
  iteration: number,
  setApiEnabled: (enabled: boolean) => void,
) {
  const { measure } = controls(page);
  if ((pass === "scale" || pass === "scale-mobile") && file) {
    await checkDashboard(page, origin, file, {
      mobile,
      exhaustive,
      output,
    });
    await checkStatistics(page, file, measure, exhaustive);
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
    case "sources":
      if (!file) {
        throw new Error("Missing historical source");
      }
      return checkSources(page, file);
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
        await checkRecovery(page, measure);
        await checkMalformedQuery(page, measure);
      }
      return;
    default:
      throw new Error(`Missing setup or fixture for ${pass}`);
  }
}

type Failures = Map<number, { name: string; reason: string }>;
async function saveCoverage(page: Page, firstSample: number, failed: Failures) {
  const observed = await page
    .evaluate(() => ({
      observations: document.readDashboardControls?.().observations,
      loading: document.readLoading?.(),
    }))
    .catch(() => undefined);
  if (observed?.observations && observed.loading) {
    report.observations.push(...observed.observations);
    loading.push(...observed.loading);
  } else {
    process.exitCode = 1;
    console.error("Missing control inventory or loading observations");
  }
  const scale = pass === "scale" || pass === "scale-mobile";
  if (scale && !statisticsCoverage.length) {
    for (const name of statisticsCases(true)) {
      statisticsCoverage.push({
        name,
        status: "skipped",
        reason: "not reached",
      });
    }
  }
  report.scenarios.push(
    ...logCoverage.splice(0),
    ...statisticsCoverage.splice(0),
  );
  if (!scale) {
    for (const [offset, { action }] of samples.slice(firstSample).entries()) {
      const index = firstSample + offset;
      const reason = failed.get(index)?.reason;
      report.scenarios.push(
        reason
          ? { name: action, status: "failed", reason }
          : { name: action, status: "passed" },
      );
      failed.delete(index);
    }
  }
  for (const { name, reason } of failed.values()) {
    report.scenarios.push({ name, status: "failed", reason });
  }
  writeFileSync(`${output}/${pass}-coverage.json`, JSON.stringify(report));
}

function launch() {
  switch (process.env.BOMBADIL_BROWSER) {
    case "webkit":
      return webkit.launch();
    case "firefox":
      return firefox.launch();
    default:
      return chromium.launch({
        executablePath: process.env.CHROME,
        channel: process.env.CHROME ? undefined : "chrome",
      });
  }
}
const browser = await launch();
async function runOnce(origin: string, iteration: number) {
  const page = await browser.newPage({
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1440, height: 1000 },
    hasTouch: mobile,
    locale: "en-US",
    timezoneId: "UTC",
  });
  page.setDefaultTimeout(file ? timeout : 15_000);
  await page.addInitScript({ content: `(${installInventory.toString()})();` });
  await page.addInitScript({
    content: `(${installLoading.toString()})(document, ${JSON.stringify(busySelector)}, (${createLoadingTracker.toString()})(${timingBudgetMs}));`,
  });
  let apiEnabled = true;
  const problems = new Set<string>();
  const dashboardError = new Error("Dashboard reported errors");
  const firstSample = samples.length;
  const failed: Failures = new Map();
  const fail = (message: string) => {
    const detail = `${currentAction}: ${message}`;
    if (!failed.has(currentIndex)) {
      failed.set(currentIndex, { name: currentAction, reason: message });
    }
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
      demoOutage(!apiEnabled, injectedNotices, message.text())
    ) {
      console.error("Demo API unavailable", message.text().split("\n")[0]);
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
    if (
      ![
        "net::ERR_ABORTED",
        "NS_BINDING_ABORTED",
        "Load request cancelled",
      ].includes(cause ?? "")
    ) {
      fail(`${cause} on ${new URL(request.url()).pathname}`);
    }
  });
  await page.exposeFunction("dashboardNotice", (text: string) => {
    if (
      !(
        injectedNotices.includes(text) ||
        (pass === "demo" && !apiEnabled && text.startsWith("Unreachable: "))
      )
    ) {
      fail(text);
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
            window.dashboardNotice(text);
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
    for (const result of logCoverage) {
      if (result.status === "failed") {
        problems.add(`${result.name}: ${result.reason}`);
      }
    }
    if (problems.size) {
      throw dashboardError;
    }
  } catch (error) {
    if (error !== dashboardError && !failed.has(currentIndex)) {
      failed.set(currentIndex, {
        name: currentAction,
        reason: String(error).split("\n")[0] ?? "Check failed",
      });
    }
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
    await saveCoverage(page, firstSample, failed);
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
  console.log(JSON.stringify({ samples, loading }));
  await browser.close();
}
