import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { ScriptReport } from "./coverage";
import { controlCoverage, scriptReport } from "./coverage";
import type { Pass } from "./environment";
import {
  buildImage,
  passes,
  scale,
  storedLogs,
  withDashboard,
} from "./environment";
import { logSamples } from "./log-samples";
import { filterCases, searches, supportsScale } from "./matrix";
import { focusedControls, plannedControls } from "./plan";
import { providers } from "./providers";
import type { Measurements } from "./report";
import { readMeasurements, timings } from "./report";
import { analyzeTrace } from "./trace";
import { writeWalk } from "./walk-data";

const cache = resolve(
  process.env.XDG_CACHE_HOME || resolve(homedir(), ".cache"),
  "blocky-ui",
  "bombadil",
);

const { values } = parseArgs({
  options: {
    help: { type: "boolean", short: "h" },
    provider: { type: "string", default: "sqlite" },
    browser: { type: "string", default: "chromium" },
    "enforce-coverage": { type: "boolean" },
    database: { type: "string" },
    rows: { type: "string" },
    duration: { type: "string" },
    only: { type: "string" },
    repeat: { type: "string", default: "1" },
    exhaustive: { type: "boolean" },
    enforce: { type: "boolean" },
  },
});
if (values.help) {
  console.log(`Usage: bun run test:bombadil [options]

  --only <setup>     ${passes.join(", ")}
  --provider <name>  ${providers.join(", ")} (default: sqlite)
  --browser <name>   chromium, firefox or webkit for Playwright. Bombadil uses Chrome.
  --rows <count>     Cache this many synthetic queries (default: 500000).
  --database <file>  Reuse a synthetic SQLite fixture instead of generating rows.
  --exhaustive       Expand pagination, chart and ranking checks.
  --duration <sec>   Set the exploration time per phase. Aggressive phases cap at 30s.
  --repeat <count>   Repeat scripted checks with fresh browsers and a warm server.
  --enforce          Fail on actions or continuous visible loads lasting at least one second.
  --enforce-coverage Fail on missed required controls or unregistered controls.

Non-SQLite providers use generated rows and run only scale and scale-mobile.
The focused setup covers live queries, filtering, paging and blocking.
Cache: ${cache}
Set CHROME to a Chromium executable or CONTAINER_RUNTIME to docker or podman.
Inspect a saved trace with bun x bombadil browser inspect <trace.bin>.`);
  process.exit(0);
}
const selectedProvider = providers.find((name) => name === values.provider);
if (!selectedProvider) {
  throw new Error(`--provider requires one of ${providers.join(", ")}`);
}
const provider = selectedProvider;
if (!["chromium", "firefox", "webkit"].includes(values.browser)) {
  throw new Error("--browser requires chromium, firefox or webkit");
}
if (
  provider !== "sqlite" &&
  (values.database !== undefined ||
    (values.only && !["scale", "scale-mobile"].includes(values.only)))
) {
  throw new Error(
    "Non-SQLite providers require generated data and scale or scale-mobile",
  );
}
const selected = passes.filter(
  (pass) =>
    (!values.only || pass === values.only) &&
    (provider === "sqlite" || scale(pass)),
);
if (!selected.length || values.only === "") {
  throw new Error(`--only requires one of ${passes.join(", ")}`);
}
if (values.rows !== undefined && values.database !== undefined) {
  throw new Error("Choose either --rows or --database");
}
for (const [flag, value] of [
  ["rows", values.rows],
  ["repeat", values.repeat],
  ["duration", values.duration],
]) {
  if (
    value !== undefined &&
    (!Number.isSafeInteger(Number(value)) || Number(value) < 1)
  ) {
    throw new Error(`--${flag} must be a positive integer`);
  }
}

function scaleDatabase(): string | undefined {
  if (values.database !== undefined) {
    if (!statSync(values.database).isFile() || values.database.includes(",")) {
      throw new Error("Expected a SQLite file with no commas in its path");
    }
    return resolve(values.database);
  }
  if (!selected.some(storedLogs)) {
    return;
  }
  return execFileSync(
    "node",
    ["scripts/bombadil/dataset.ts", cache, values.rows ?? "500000"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    },
  ).trim();
}

const output = "test-results/bombadil";

process.once("SIGINT", () => {
  process.exitCode = 130;
});
process.once("SIGTERM", () => {
  process.exitCode = 143;
});

const samples: Measurements["samples"] = [];
const loading: (Measurements["loading"][number] & { phase: string })[] = [];

const errors: string[] = [];
const random: Record<string, unknown> = {};

const coverage = new Map<Pass, ScriptReport>();

function recordLoading(phase: string, waits: Measurements["loading"]) {
  for (const wait of waits) {
    loading.push({ phase, ...wait });
    console.log(
      `${phase} / ${wait.region} loading for ${wait.unfinished ? "at least " : ""}${Math.round(wait.ms)} ms`,
    );
  }
}

function coverageFor(setups: Pass[]) {
  const registered = setups.flatMap(plannedControls);
  return controlCoverage(
    registered,
    setups.flatMap((pass) => coverage.get(pass)?.observations ?? []),
    setups.length === 1 && setups[0] === "focused"
      ? focusedControls
      : registered,
  );
}

function save() {
  const report = timings(samples);
  const completed = Object.groupBy(samples, (sample) => sample.action);
  const missingFilters = selected
    .filter(scale)
    .flatMap((pass) =>
      filterCases
        .filter(
          (name) =>
            (completed[`${pass} / ${name}`]?.length ?? 0) <
            Number(values.repeat),
        )
        .map((name) => `${pass} / ${name}`),
    );
  const setups = Object.fromEntries(
    selected.map((pass) => {
      const entry = coverage.get(pass);
      return [
        pass,
        {
          ...coverageFor([pass]),
          scenarios: entry?.scenarios ?? [],
        },
      ];
    }),
  );
  const overall = coverageFor(selected);
  writeFileSync(
    `${traces}/coverage.json`,
    JSON.stringify({ overall, setups }, null, 2),
  );
  const reportWithCoverage = {
    provider,
    browser: values.browser,
    ...report,
    loading,
    missingFilters,
    random,
    errors,
  };
  writeFileSync(
    `${traces}/timings.json`,
    JSON.stringify(reportWithCoverage, null, 2),
  );
  return { ...reportWithCoverage, overall, setups };
}

function fail(pass: Pass, detail: string) {
  const message = `${pass}: ${detail}`;
  console.error(message);
  errors.push(message);
}

function measure(pass: Pass, url: string, proxy?: string) {
  const measured = spawnSync(
    "node",
    [
      "scripts/bombadil/measure.ts",
      url,
      pass,
      values.repeat,
      storedLogs(pass) && database ? database : "",
      traces,
      values.exhaustive ? "exhaustive" : "standard",
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...process.env,
        BOMBADIL_PROXY: proxy,
        BOMBADIL_BROWSER: values.browser,
      },
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (measured.error) {
    throw measured.error;
  }
  const inventory = `${traces}/${pass}-coverage.json`;
  if (existsSync(inventory)) {
    coverage.set(
      pass,
      scriptReport.parse(JSON.parse(readFileSync(inventory, "utf8"))),
    );
  }
  const results = measured.stdout.trim()
    ? readMeasurements(measured.stdout)
    : { samples: [], loading: [] };
  recordLoading(`${pass} / scripted`, results.loading);
  samples.push(
    ...results.samples.map(({ action, ms }) => ({
      action: `${pass} / ${action}`,
      ms,
    })),
  );
  if (measured.status !== 0 || !results.samples.length) {
    const path = `${traces}/${pass}-failure.txt`;
    fail(
      pass,
      existsSync(path)
        ? `${readFileSync(path, "utf8").slice(0, 2000)}\nSee ${path}`
        : `Browser exited ${measured.status ?? measured.signal} without a failure report. See the browser output.`,
    );
  }
  save();
  return measured.status === 0 && results.samples.length > 0;
}

async function exercise(pass: Pass, url: string, proxy?: string) {
  const completed = measure(pass, url, proxy);
  await setImmediate();
  if (!completed && pass === "focused") {
    fail(pass, "Skipping exploration because the writable log setup failed");
    return;
  }
  if (process.exitCode) {
    return;
  }
  let total = 0;
  if ((scale(pass) || pass === "desktop" || pass === "mobile") && database) {
    if (!existsSync(walk)) {
      using db = new DatabaseSync(database, { readOnly: true });
      writeWalk(
        logSamples(db, !!values.exhaustive, `${traces}/log-samples.json`),
        walk,
      );
    }
    total += await explore(pass, url, "walk");
    await setImmediate();
    if (process.exitCode) {
      return total;
    }
  }
  const normal = total + (await explore(pass, url, "free"));
  await setImmediate();
  if (pass === "focused" || process.exitCode) {
    return normal;
  }
  return normal + (await explore(pass, url, "aggressive"));
}

async function explore(
  pass: Pass,
  url: string,
  kind: "free" | "aggressive" | "walk",
) {
  const phase = kind === "free" ? pass : `${pass}-${kind}`;
  const aggressive = kind === "aggressive";
  const mobile = pass === "mobile" || pass === "scale-mobile";
  const multi = pass === "desktop" || pass === "mobile";
  const mode = scale(pass) ? "scale" : pass;
  const setup = `${url}/?setup=${multi ? "multi" : mode}${aggressive ? "&aggressive=1" : ""}`;
  const trace = `${traces}/${phase}.bin`;
  const spec =
    pass === "focused"
      ? "scripts/bombadil/spec.ts"
      : "scripts/bombadil/explore.ts";
  const seconds = Number(
    values.duration ?? (kind === "free" && storedLogs(pass) ? 330 : 60),
  );
  const driver = spawnSync(
    "bombadil",
    [
      "browser",
      "test",
      setup,
      kind === "walk" ? walk : spec,
      "--time-limit",
      `${aggressive ? Math.min(30, seconds) : seconds}s`,
      "--width",
      mobile ? "390" : "1440",
      "--height",
      mobile ? "844" : "1000",
      "--headless",
      "--output-path",
      trace,
    ],
    { stdio: "inherit" },
  );
  if (driver.error) {
    throw driver.error;
  }
  if (driver.status !== 0) {
    fail(
      pass,
      `Bombadil exited ${driver.status ?? driver.signal}. Inspect ${trace}`,
    );
  }
  const result = await analyzeTrace(trace);
  const entry = coverage.get(pass) ?? { observations: [], scenarios: [] };
  entry.observations.push(...result.observations);
  coverage.set(pass, entry);
  for (const problem of result.errors) {
    fail(pass, `${phase} / ${problem}`);
  }
  if (!result.samples.length) {
    fail(pass, "No completed random actions recorded");
  }
  return recordRandom(pass, phase, result);
}
function recordRandom(
  pass: Pass,
  phase: string,
  { loading: waits, ...result }: Awaited<ReturnType<typeof analyzeTrace>>,
) {
  recordLoading(`${phase} / random`, waits);
  const report = timings(result.samples);
  const clicked = new Set(result.clicked);
  const missed =
    pass === "focused" || phase.endsWith("-walk")
      ? undefined
      : result.seen.filter((name) => !clicked.has(name));
  const violations = report.violations + timings(result.unfinished).violations;
  random[phase] = { ...result, ...report, missed, violations };
  console.log(
    `${phase}: ${result.samples.length} random actions, ${result.unfinished.length} unfinished, ${violations} at least one second${missed ? `, ${missed.length} control labels seen without a click` : ""}`,
  );
  return violations;
}

const database = scaleDatabase();
if (database && selected.some(scale)) {
  using db = new DatabaseSync(database, { readOnly: true });
  if (!supportsScale(db)) {
    throw new Error(
      `Scale needs 100 queries in the fixture's latest 24 hours, including ${searches.domain}. Use --rows 3000 or more.`,
    );
  }
}
mkdirSync(output, { recursive: true });
const traces = mkdtempSync(`${output}/run-`);
console.log(`Bombadil traces: ${traces}`);
const walk = `${traces}/walk.mjs`;
const image = buildImage(traces);
let randomMisses = 0;
for (const pass of selected) {
  // biome-ignore lint/performance/noAwaitInLoops: Deliver termination signals before starting the next setup.
  await setImmediate();
  if (process.exitCode) {
    break;
  }
  try {
    randomMisses +=
      (await withDashboard(
        { pass, provider, image, database },
        exercise,
        fail,
      )) ?? 0;
  } catch (error) {
    fail(pass, String(error));
  }
  save();
}
const report = save();
for (const [pass, result] of Object.entries(report.setups)) {
  console.log(
    `${pass}: ${result.unregistered.length} unregistered controls, ${result.untouched.length} untouched, ${result.notReached.length} not reached`,
  );
}
const { controls, unregistered } = report.overall;
const planned = controls.filter((control) => control.required);
const interacted = planned.filter(
  (control) => control.status === "interacted",
).length;
console.log(
  `Interacted with ${interacted} of ${planned.length} planned controls across the selected setups.`,
);
console.log(`Coverage: ${traces}/coverage.json`);
if (report.missingFilters.length && !process.exitCode) {
  for (const pass of selected.filter(scale)) {
    const missing = report.missingFilters.filter((name) =>
      name.startsWith(`${pass} / `),
    );
    if (missing.length) {
      fail(pass, `Missing ${missing.length} filter cases. See timings.json`);
    }
  }
  save();
}
console.log(
  `At least one second | scripted actions ${report.violations}/${samples.length} | random actions ${randomMisses} | visible loading intervals ${loading.length}\nReport: ${traces}/timings.json`,
);
if (values["enforce-coverage"] && !report.overall.complete) {
  errors.push(
    `Coverage incomplete. ${planned.length - interacted} planned controls missed, ${unregistered.length} unregistered. See coverage.json`,
  );
  console.error(errors.at(-1));
  save();
}
if (
  errors.length ||
  (values.enforce && report.violations + randomMisses + loading.length > 0)
) {
  process.exitCode ||= 1;
}
