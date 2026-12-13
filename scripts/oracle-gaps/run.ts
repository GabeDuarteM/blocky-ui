import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import oracles from "@tanstack/oracles/package.json";
import { z } from "zod";
import { compareReviews, coverage, digest, identify } from "./review";

const sources = {
  providers: [
    "src/server/logs/sql/base-provider.ts",
    "src/server/logs/csv/provider.ts",
    "src/server/logs/sqlite/provider.ts",
    "src/server/logs/mysql/provider.ts",
    "src/server/logs/aggregation-utils.ts",
    "src/server/logs/victorialogs/provider.ts",
    "src/server/logs/postgres/provider.ts",
    "src/server/logs/coordinator.ts",
  ],
  policy: ["scripts/test-policy.ts", "scripts/oracle-gaps/review.ts"],
} as const;

const text = z.string().trim().min(1);
const hash = z.string().regex(/^[a-f0-9]{24}$/u);
const record = z.strictObject({
  reason: text,
  evidence: text,
  witness: z.strictObject({ file: text, hash: hash.optional() }).optional(),
  gaps: z.record(text, hash),
});

function sourceText(path: string) {
  return readFileSync(path, "utf8").replaceAll("\r\n", "\n");
}

function readBaseline(suite: keyof typeof sources) {
  const file = join(import.meta.dirname, `${suite}.json`);
  const records = z.array(record).parse(JSON.parse(readFileSync(file, "utf8")));
  const reviews = new Map<string, string>();
  for (const { gaps, reason, witness } of records) {
    if (Object.keys(gaps).length === 0) {
      throw new Error(`Empty review in ${file}: ${reason}`);
    }
    if (witness) {
      const current = existsSync(witness.file)
        ? digest(sourceText(witness.file))
        : "missing";
      if (current !== witness.hash) {
        console.error(
          `Recheck evidence for "${reason}" in ${witness.file} (${current}).`,
        );
        process.exitCode = 1;
      }
    }
    for (const [key, stamp] of Object.entries(gaps)) {
      if (reviews.has(key)) {
        throw new Error(`Duplicate review for ${key}`);
      }
      reviews.set(key, stamp);
    }
  }
  const snapshot = z
    .strictObject({
      caught: z.array(text).min(1),
      oracles: z.record(text, hash),
    })
    .parse(
      JSON.parse(
        readFileSync(
          join(import.meta.dirname, `${suite}.coverage.json`),
          "utf8",
        ),
      ),
    );
  const keys = new Set(reviews.keys());
  for (const key of snapshot.caught) {
    if (keys.has(key)) {
      throw new Error(`Duplicate baseline entry for ${key}`);
    }
    keys.add(key);
  }
  return { reviews, ...snapshot };
}

const reportSchema = z.object({
  provisional: z.literal(false),
  nondeterministic: z.array(z.never()),
  baseline: z
    .array(
      z.object({
        passed: z.number().positive(),
        failed: z.literal(0),
        skipped: z.literal(0),
      }),
    )
    .min(1),
  options: z.object({
    pkg: text,
    seed: text,
    only: z.array(z.string()).optional(),
    sample: z.number().optional(),
    diffBase: z.unknown().optional(),
  }),
  results: z
    .array(
      z.object({
        id: text,
        key: text,
        source: text,
        function: text,
        operator: text,
        outcome: z.enum([
          "killed",
          "unowned",
          "survived",
          "unreached",
          "crashed",
          "setup-error",
          "random-only-kill",
          "agreement-only-kill",
          "unregistered-kill",
        ]),
        class: text.optional(),
        detail: text.optional(),
        oracleFiles: z.array(text),
      }),
    )
    .min(1),
});

function inputHashes(seed: string) {
  const hashes = new Map<string, string>();
  return (file: string) => {
    const cached = hashes.get(file);
    if (cached) {
      return cached;
    }
    const stamp = digest([oracles.version, seed, sourceText(file)]);
    hashes.set(file, stamp);
    return stamp;
  };
}

function checkReport(
  out: string,
  suite: keyof typeof sources,
  baseline: ReturnType<typeof readBaseline>,
) {
  const report = reportSchema.parse(
    JSON.parse(readFileSync(join(out, "results.json"), "utf8")),
  );
  const { options, results } = report;
  const partial =
    options.only !== undefined ||
    options.sample !== undefined ||
    options.diffBase !== undefined;
  const ids = new Map<string, string>();
  for (const result of results) {
    result.oracleFiles = result.oracleFiles.map((owner) =>
      relative(options.pkg, owner).replaceAll("\\", "/"),
    );
    const key = identify(result);
    if (ids.has(key)) {
      throw new Error(`Duplicate mutation key ${key}`);
    }
    ids.set(key, result.id);
  }
  const fileHash = inputHashes(options.seed);
  const comparison = compareReviews(baseline, results, fileHash, partial);
  const snapshot = coverage(results, fileHash);
  console.log(`Caught ${snapshot.caught.length} mutations.`);
  if (!partial) {
    writeFileSync(
      join(out, `${suite}.coverage.json`),
      `${JSON.stringify(snapshot, null, 2)}\n`,
    );
  }
  const file = join(out, "reviews.json");
  writeFileSync(
    file,
    `${JSON.stringify({ partial, ...comparison }, null, 2)}\n`,
  );
  console.log(`Gap reviews${partial ? " (partial)" : ""} in ${file}`);
  for (const [status, group] of Object.entries(comparison)) {
    const keys = Array.isArray(group) ? group : Object.keys(group);
    console.log(`${status}: ${keys.length}`);
    if (status === "reviewed" || keys.length === 0) {
      continue;
    }
    for (const key of keys) {
      console.log(ids.has(key) ? `  ${ids.get(key)}  ${key}` : `  ${key}`);
    }
    process.exitCode = 1;
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === "validate") {
  readBaseline("providers");
  readBaseline("policy");
} else {
  const suite = z.enum(["providers", "policy"]).parse(command);
  const baseline = readBaseline(suite);
  const defaults =
    suite === "providers"
      ? ["--contexts", "9", "--test-timeout", "300000"]
      : [];
  const index = args.lastIndexOf("--out");
  const out =
    index < 0
      ? mkdtempSync(join(tmpdir(), `blocky-${suite}-`))
      : args[index + 1];
  if (!out) {
    throw new Error("Missing --out directory");
  }
  if (resolve(out) === import.meta.dirname) {
    throw new Error("Choose an output directory separate from the baselines.");
  }
  if (index < 0) {
    args.push("--out", out);
  }
  const run = spawnSync(
    "oracle-gaps",
    [
      "--package",
      ".",
      "--pool",
      "forks",
      "--seed",
      "1",
      ...defaults,
      "--source",
      sources[suite].join(","),
      ...args,
    ],
    {
      stdio: "inherit",
      env: { ...process.env, BLOCKY_ORACLE_GAPS: suite },
    },
  );
  if (run.error) {
    throw run.error;
  }
  if (run.status !== 0) {
    process.exitCode = run.status ?? 1;
  } else if (!(args.includes("--help") || args.includes("--stop-daemon"))) {
    checkReport(resolve(out), suite, baseline);
  }
}
