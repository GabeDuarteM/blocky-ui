import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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
import { queries } from "./fixture.js";
import { filterCases, searches, supportsScale } from "./matrix";
import { readSamples, timings } from "./report";
import { analyzeTrace } from "./trace";

const { values } = parseArgs({
  options: {
    database: { type: "string" },
    rows: { type: "string" },
    duration: { type: "string" },
    only: { type: "string" },
    repeat: { type: "string", default: "1" },
    enforce: { type: "boolean" },
  },
});
const passes = [
  "scale",
  "desktop",
  "mobile",
  "focused",
  "statistics",
  "demo",
] as const;
type Pass = (typeof passes)[number];
const selected = passes.filter((pass) => !values.only || pass === values.only);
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

function storedLogs(pass: Pass) {
  return pass === "scale" || pass === "desktop" || pass === "mobile";
}

function scaleDatabase() {
  if (values.database !== undefined) {
    if (!statSync(values.database).isFile() || values.database.includes(",")) {
      throw new Error("Expected a SQLite file with no commas in its path");
    }
    return resolve(values.database);
  }
  if (!selected.some(storedLogs)) {
    return;
  }
  const cache = resolve(
    process.env.XDG_CACHE_HOME || resolve(homedir(), ".cache"),
    "blocky-ui",
    "bombadil",
  );
  return execFileSync(
    "node",
    ["scripts/bombadil/dataset.ts", cache, values.rows ?? "500000"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    },
  ).trim();
}

const runtime =
  process.env.CONTAINER_RUNTIME ??
  (spawnSync("docker", ["info"]).status === 0 ? "docker" : "podman");
const output = "test-results/bombadil";

process.once("SIGINT", () => {
  process.exitCode = 130;
});
process.once("SIGTERM", () => {
  process.exitCode = 143;
});

function container(...args: string[]) {
  return execFileSync(runtime, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

function request(...args: string[]) {
  execFileSync("curl", ["-fsS", "--noproxy", "*", "--max-time", "5", ...args], {
    stdio: ["ignore", "ignore", "inherit"],
  });
}

function waitFor(url: string) {
  request("--retry", "30", "--retry-all-errors", "--retry-delay", "1", url);
}

const samples: ReturnType<typeof readSamples> = [];
const errors: string[] = [];
const random: Record<string, unknown> = {};

function save() {
  const report = timings(samples);
  const completed = Object.groupBy(samples, (sample) => sample.action);
  const missingFilters = selected.includes("scale")
    ? filterCases.filter(
        (name) =>
          (completed[`scale / ${name}`]?.length ?? 0) < Number(values.repeat),
      )
    : [];
  const reportWithCoverage = { ...report, missingFilters, random, errors };
  writeFileSync(
    `${traces}/timings.json`,
    JSON.stringify(reportWithCoverage, null, 2),
  );
  return reportWithCoverage;
}

function fail(pass: Pass, detail: string) {
  const message = `${pass}: ${detail}`;
  console.error(message);
  errors.push(message);
}

function measure(pass: Pass, url: string) {
  const measured = spawnSync(
    "node",
    [
      "scripts/bombadil/measure.ts",
      url,
      pass,
      values.repeat,
      storedLogs(pass) && database ? database : "",
      traces,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  if (measured.error) {
    throw measured.error;
  }
  const results = measured.stdout.trim() ? readSamples(measured.stdout) : [];
  samples.push(
    ...results.map(({ action, ms }) => ({ action: `${pass} / ${action}`, ms })),
  );
  if (measured.status !== 0 || !results.length) {
    const path = `${traces}/${pass}-failure.txt`;
    fail(
      pass,
      existsSync(path)
        ? `${readFileSync(path, "utf8").slice(0, 2000)}\nSee ${path}`
        : `Browser exited ${measured.status ?? measured.signal} without a failure report. See the browser output.`,
    );
  }
  save();
  return measured.status === 0 && results.length > 0;
}

async function exercise(pass: Pass, url: string) {
  const completed = measure(pass, url);
  await setImmediate();
  if (!completed && pass === "focused") {
    fail(pass, "Skipping exploration because the writable log setup failed");
    return;
  }
  if (process.exitCode) {
    return;
  }
  const multi = pass === "desktop" || pass === "mobile";
  const setup = `${url}/?setup=${multi ? "multi" : pass}`;
  const trace = `${traces}/${pass}.bin`;
  const spec =
    pass === "focused"
      ? "scripts/bombadil/spec.ts"
      : "scripts/bombadil/explore.ts";
  const seconds = Number(values.duration ?? (storedLogs(pass) ? 330 : 60));
  const driver = spawnSync(
    "bombadil",
    [
      "browser",
      "test",
      setup,
      spec,
      "--time-limit",
      `${seconds}s`,
      "--width",
      pass === "mobile" ? "390" : "1440",
      "--height",
      pass === "mobile" ? "844" : "1000",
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
  for (const problem of result.errors) {
    fail(pass, problem);
  }
  if (!result.samples.length) {
    fail(pass, "No completed random actions recorded");
  }
  const report = timings(result.samples);
  const clicked = new Set(result.clicked);
  const missed =
    pass === "focused"
      ? undefined
      : result.seen.filter((name) => !clicked.has(name));
  const violations = report.violations + timings(result.unfinished).violations;
  random[pass] = { ...result, ...report, missed, violations };
  console.log(
    `${pass}: ${result.samples.length} random actions, ${result.unfinished.length} unfinished, ${violations} at least one second${missed ? `, ${missed.length} control labels seen without a click` : ""}`,
  );
  return violations;
}

async function run(pass: Pass) {
  console.log(`Running Bombadil (${pass})`);
  const multi = pass === "desktop" || pass === "mobile";
  const network = `bombadil-${randomUUID()}`;
  const containers: string[] = [];

  function start(...args: string[]) {
    const id = container("run", "--detach", "--network", network, ...args);
    containers.unshift(id);
    return id;
  }

  function startBlocky(alias: string) {
    const id = start(
      "--network-alias",
      alias,
      "--user",
      "0:0",
      "-p",
      "127.0.0.1::4000",
      "-v",
      `${resolve("scripts/bombadil/blocky.yml")}:/config.yml:ro,z`,
      "-v",
      "/logs",
      "ghcr.io/0xerr0r/blocky:v0.35.0",
      "-c",
      "/config.yml",
    );
    const api = `http://${container("port", id, "4000/tcp")}`;
    waitFor(`${api}/api/blocking/status`);
    for (const query of queries) {
      request(
        "--json",
        JSON.stringify({ query, type: "A" }),
        `${api}/api/query`,
      );
    }
    return id;
  }

  container("network", "create", network);
  try {
    const config: string[] = [];
    if (pass === "demo") {
      config.push("-e", "DEMO_MODE=true");
    } else {
      start(
        "--network-alias",
        "resolver",
        "-v",
        `${resolve("scripts/bombadil/Corefile")}:/Corefile:ro,z`,
        "coredns/coredns:1.12.1",
      );
      const primary = startBlocky("primary");
      if (storedLogs(pass) && database) {
        config.push(
          "--mount",
          `type=bind,source=${database},target=/logs/query.db,readonly`,
          "-v",
          `${resolve("scripts/bombadil/clock.ts")}:/clock.ts:ro,z`,
          "-e",
          "NODE_OPTIONS=--import=file:///clock.ts",
          "-e",
          "QUERY_LOG_TARGET=/logs/query.db",
        );
      } else if (pass !== "statistics") {
        config.push(
          "--volumes-from",
          `${primary}:ro`,
          "-e",
          "QUERY_LOG_TARGET=/logs/query.db",
        );
      }
      if (multi) {
        startBlocky("secondary");
        config.push(
          "-v",
          `${resolve("scripts/bombadil/servers.yml")}:/blocky-ui.yml:ro,z`,
          "-e",
          "BLOCKY_UI_CONFIG=/blocky-ui.yml",
        );
      } else {
        config.push("-e", "BLOCKY_API_URL=http://primary:4000");
      }
      if (pass === "focused" || pass === "scale") {
        config.push("-e", "QUERY_LOG_TYPE=sqlite");
      }
    }
    const ui = start("-p", "127.0.0.1::3000", ...config, image);
    const url = `http://${container("port", ui, "3000/tcp")}`;
    waitFor(url);

    return await exercise(pass, url);
  } finally {
    const cleanup = containers.map((id) => ["rm", "-fv", id]);
    cleanup.push(["network", "rm", network]);
    for (const args of cleanup) {
      const result = spawnSync(runtime, args, {
        stdio: ["ignore", "ignore", "inherit"],
      });
      if (result.status !== 0) {
        console.error(`Cleanup failed: ${runtime} ${args.join(" ")}`);
        process.exitCode ||= 1;
      }
    }
  }
}

const database = scaleDatabase();
if (database && selected.includes("scale")) {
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
const imageFile = `${traces}/image`;
execFileSync(
  runtime,
  ["build", "--iidfile", imageFile, "-t", "localhost/blocky-ui-bombadil", "."],
  { stdio: "inherit" },
);
const image = readFileSync(imageFile, "utf8").trim();

let randomMisses = 0;
for (const pass of selected) {
  // biome-ignore lint/performance/noAwaitInLoops: Deliver termination signals before starting the next setup.
  await setImmediate();
  if (process.exitCode) {
    break;
  }
  try {
    randomMisses += (await run(pass)) ?? 0;
  } catch (error) {
    fail(pass, String(error));
  }
  save();
}
const report = save();
if (report.missingFilters.length && !process.exitCode) {
  fail(
    "scale",
    `Missing ${report.missingFilters.length} filter cases. See timings.json`,
  );
  save();
}
console.log(
  `${report.violations} of ${samples.length} scripted actions and ${randomMisses} random actions took at least one second. Report: ${traces}/timings.json`,
);
if (errors.length || (values.enforce && report.violations + randomMisses > 0)) {
  process.exitCode ||= 1;
}
