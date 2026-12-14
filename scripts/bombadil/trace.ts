import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { Observation } from "./coverage";
import { observation } from "./coverage";
import { loadingWait } from "./report";

const actionSchema = z
  .union([z.string(), z.record(z.string(), z.unknown())])
  .nullable();
const feedbackSchema = z.object({
  busy: z.boolean(),
  errors: z.array(z.string()),
  controls: z.array(z.string()),
  observations: z.array(observation).default([]),
  loading: z.array(loadingWait).default([]),
});

const rowSchema = z.union([
  z.object({
    index: z.int().nonnegative(),
    metadata: z.object({
      timestamp: z.int(),
      action: actionSchema,
      snapshots: z
        .array(z.object({ name: z.string().nullish(), value: z.unknown() }))
        .transform((snapshots) => {
          const item = snapshots.find((entry) => entry.name === "feedback");
          if (!item) {
            throw new Error("Missing dashboard feedback");
          }
          const model = snapshots.find((entry) => entry.name === "history");
          const mismatch = model
            ? z.object({ mismatch: z.string() }).parse(model.value).mismatch
            : "";
          const feedback = feedbackSchema.parse(item.value);
          return {
            ...feedback,
            busy: feedback.busy || Boolean(mismatch),
            mismatch,
          };
        }),
      violations: z.array(
        z
          .object({ name: z.string() })
          .transform(({ name }) => `Property ${name} failed`),
      ),
    }),
  }),
  z.object({
    action: actionSchema,
    error: z.object({ kind: z.string(), message: z.string().optional() }),
  }),
]);

const fingerprint = z.object({
  accessible_name: z.string().trim().nullish(),
  text_content: z.string().trim().nullish(),
  role: z.string().nullish(),
  id: z.string().nullish(),
  placeholder: z.string().nullish(),
  tag: z.string(),
});

function describe(action: z.infer<typeof actionSchema>) {
  if (action === null || typeof action === "string") {
    return { label: action ?? "Navigation" };
  }
  const [kind, details] = Object.entries(action)[0] ?? [];
  if (!kind) {
    throw new Error("Missing Bombadil action name");
  }
  if (kind === "Click" || kind === "DoubleClick") {
    const { fingerprint: target } = z.object({ fingerprint }).parse(details);
    const control = target.accessible_name || target.text_content;
    const prefix = target.role === "option" ? `${kind} option` : kind;
    const name = control || target.id || target.placeholder || target.tag;
    return { label: `${prefix} ${name}`, control };
  }
  if (kind === "PressKey") {
    const { code } = z.object({ code: z.int() }).parse(details);
    return { label: `${kind} ${code}` };
  }
  if (kind === "Custom") {
    const custom = z
      .object({ name: z.string(), arguments: z.array(z.unknown()) })
      .parse(details);
    return {
      label: `${custom.name}(${custom.arguments.map((arg) => JSON.stringify(arg)).join(", ")})`,
    };
  }
  return { label: kind };
}

export async function reduceTrace(
  lines: AsyncIterable<string> | Iterable<string>,
) {
  const samples: { action: string; ms: number }[] = [];
  const loading = new Map<string, z.infer<typeof loadingWait>>();
  const errors: string[] = [];
  const observations: Observation[] = [];
  const duringBusy: string[] = [];
  let busy: boolean | undefined;
  const seen = new Set<string>();
  const clicked = new Set<string>();
  const unfinished: typeof samples = [];
  let previous = 0;
  let mismatch = "";
  let previousErrors = new Set<string>();
  let nextIndex = 0;
  let pending: { action: string; start: number } | undefined;

  function recordFeedback(feedback: z.infer<typeof feedbackSchema>) {
    observations.push(...feedback.observations);
    for (const wait of feedback.loading) {
      loading.set(`${wait.navigation}:${wait.id}`, wait);
    }
    for (const control of feedback.controls) {
      seen.add(control);
    }
  }

  function reportErrors(index: number, label: string, issues: string[]) {
    const currentErrors = new Set(issues);
    for (const message of currentErrors) {
      if (!previousErrors.has(message)) {
        errors.push(`State ${index} (${label}): ${message}`);
      }
    }
    previousErrors = currentErrors;
  }

  function finish(results: typeof samples) {
    if (pending) {
      results.push({
        action: pending.action,
        ms: (previous - pending.start) / 1000,
        ...(mismatch ? { mismatch } : {}),
      });
      pending = undefined;
    }
  }

  for await (const line of lines) {
    const row = rowSchema.parse(JSON.parse(line));
    if ("error" in row) {
      if (row.error.kind !== "time_limit") {
        errors.push(
          `State ${nextIndex} (${describe(row.action).label}): ${row.error.message ?? row.error.kind}`,
        );
      }
      continue;
    }

    const { index, metadata } = row;
    const { action, snapshots: feedback, timestamp, violations } = metadata;
    recordFeedback(feedback);
    const { label, control } = describe(action);
    if (control) {
      clicked.add(control);
    }
    if (action !== "Wait" && action !== null) {
      if (busy) {
        duringBusy.push(label);
      }
      finish(unfinished);
      pending = { action: label, start: previous };
    }
    reportErrors(index, pending?.action ?? label, [
      ...feedback.errors,
      ...violations.map((message) =>
        feedback.mismatch ? `${message}: ${feedback.mismatch}` : message,
      ),
    ]);
    previous = timestamp;
    ({ busy, mismatch } = feedback);
    if (!busy) {
      finish(samples);
    }
    nextIndex = index + 1;
  }
  finish(unfinished);
  return {
    samples,
    loading: [...loading.values()],
    errors,
    unfinished,
    duringBusy,
    observations,
    seen: [...seen],
    clicked: [...clicked],
  };
}

export async function analyzeTrace(path: string) {
  const child = spawn("bombadil", ["trace", "--json", path], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout });
  try {
    const [[code], result] = await Promise.all([
      once(child, "close"),
      reduceTrace(lines),
    ]);
    if (code !== 0) {
      throw new Error(`Bombadil could not read ${path} (exit ${code})`);
    }
    return result;
  } finally {
    lines.close();
    child.kill();
  }
}
