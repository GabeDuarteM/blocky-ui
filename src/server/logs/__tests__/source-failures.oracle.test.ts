import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import { parseConfiguration } from "~/server/config/schema";
import { createLogCoordinator } from "~/server/logs/coordinator";
import type { ArbitraryValue } from "~/test/oracles";
import { observed, recordErrors } from "~/test/oracles";
import { SOURCE_FAILURE } from "./coordinator-fixtures";

const history = fc.record({
  head: fc.constantFrom("hu", "nh", "2h"),
  rest: fc.string({
    unit: fc.constantFrom("h", "u", "n", "2", "@", ":", "/", "%", " ", "\t"),
    maxLength: 6,
  }),
  target: fc.constantFrom("structured", "raw", "encoded", "multihost", "bare"),
  echoes: fc.subarray(["written", "decoded", "parsed", "target"] as const),
  thrown: fc.constantFrom("error", "wrapped", "string"),
  code: fc.constantFrom("none", "text", "number"),
});
type History = ArbitraryValue<typeof history>;

function decodes(text: string) {
  try {
    decodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}
const decode = (text: string) =>
  decodes(text) ? decodeURIComponent(text) : text;

const WRITTEN = {
  raw: (password: string) => password.replace(/[@/:]/gu, ""),
  structured: (password: string) => password,
  encoded: encodeURIComponent,
  multihost: encodeURIComponent,
  bare: () => "",
};
const REASON = "Cannot read properties of undefined (reading 'query')";

function resolve({ head, rest, ...plan }: History) {
  const written = WRITTEN[plan.target](head + rest);
  const targets = {
    structured: {
      host: "db",
      username: "blocky",
      password: written,
      database: "logs",
    },
    raw: `postgres://blocky:${written}@db:5432/logs`,
    encoded: `postgres://blocky:${written}@db:5432/logs`,
    multihost: `postgres://blocky:${written}@db1:5432,db2:5432/logs`,
    bare: "postgres://db:5432/logs",
  };
  const target = targets[plan.target];
  const urlParserPassword =
    typeof target === "string"
      ? (URL.parse(target)?.password ?? written)
      : written;
  const forms = {
    written,
    decoded: decode(written),
    parsed: decode(urlParserPassword),
    target: typeof target === "string" ? target : written,
  };
  return {
    ...plan,
    written,
    form: plan.target,
    target,
    secrets: [
      ...new Set(
        plan.target === "structured"
          ? [written]
          : [written, forms.decoded, urlParserPassword, forms.parsed],
      ),
    ].filter((secret) => secret.length > 0),
    message: `${REASON} ${plan.echoes.map((echo) => forms[echo]).join(" ")}`,
  };
}
type Plan = ReturnType<typeof resolve>;

const CODES = ["ER_ACCESS_DENIED", "1045"] as const;

function failure(plan: Plan) {
  const reason =
    plan.thrown === "string"
      ? plan.message
      : Object.assign(new Error(plan.message), {
          ...(plan.code === "text" && { code: CODES[0] }),
          ...(plan.code === "number" && { code: Number(CODES[1]) }),
        });
  return plan.thrown === "wrapped"
    ? new Error(`Failed query: outer-3 ${plan.message}`, { cause: reason })
    : reason;
}

const undecodable = (plan: Plan) =>
  plan.form === "raw" && !decodes(plan.written);

oracleProperty({
  id: "source-failures",
  owns: ["src/server/logs/coordinator.ts#sourceFailure"],
  law: {
    statement:
      "When a log source fails, the dashboard reports only that the source cannot be read, and the server log names the source, keeps the innermost reason and its error code only when the code is text, and never shows the source's password as written, percent-decoded, or as URL parsing reads it.",
    authority:
      "Database drivers repeat targets and passwords in their errors, and the server log must help diagnose a source without leaking its credentials.",
    limits:
      "Passwords in a raw URL hold none of its delimiters. Failures are observed while connecting, as a failed query reaches the same report. Only Error values carry a code.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 60,
    bases: 2,
    fixed: [
      {
        name: "multi-host URL with an encoded at sign",
        history: {
          head: "hu",
          rest: "n@2",
          target: "multihost",
          echoes: ["written", "decoded"],
          thrown: "error",
          code: "none",
        },
      },
      {
        name: "tab beside an undecodable percent in a raw URL",
        history: {
          head: "hu",
          rest: " %\t",
          target: "raw",
          echoes: ["written", "parsed"],
          thrown: "error",
          code: "none",
        },
      },
    ],
    states: ["undecodable password", "wrapped reason", "text code"],
    constructed: [
      {
        name: "undecodable password",
        enters: ["undecodable password"],
        build: (base): History => ({
          ...base,
          head: "hu",
          rest: "%n2",
          target: "raw",
          echoes: ["written"],
        }),
      },
      {
        name: "wrapped reason with a code",
        enters: ["wrapped reason", "text code"],
        build: (base): History => ({
          ...base,
          thrown: "wrapped",
          code: "text",
        }),
      },
    ],
  },
  resolve,
  reached: (plan) => [
    ...(undecodable(plan) ? ["undecodable password"] : []),
    ...(plan.thrown === "wrapped" ? ["wrapped reason"] : []),
    ...(plan.thrown !== "string" && plan.code === "text" ? ["text code"] : []),
  ],
  model: (plan) => ({
    diagnostics: [{ sourceId: "a", message: SOURCE_FAILURE }],
    named: true,
    reason: true,
    outer: false,
    code:
      plan.thrown !== "string" && plan.code === "text"
        ? "ER_ACCESS_DENIED"
        : null,
    leaked: [],
  }),
  driver: recordErrors(async (plan, observe) => {
    const configuration = parseConfiguration({
      servers: { one: { url: "http://one", logs: { source: "a" } } },
      logSources: { a: { type: "postgresql", target: plan.target } },
    });
    const logs = createLogCoordinator(configuration, () =>
      Promise.reject(failure(plan)),
    );
    const log = vi.spyOn(console, "error").mockReturnValue(undefined);
    try {
      const result = await logs.count(["one"], {});
      const line = log.mock.calls.map((call) => String(call[0])).join("\n");
      observe("failure", {
        diagnostics: result.diagnostics,
        named: line.startsWith('[logs] Log source "a" failed: '),
        reason: line.includes(REASON),
        outer: line.includes("outer-3"),
        code: CODES.find((code) => line.endsWith(` (${code})`)) ?? null,
        leaked: plan.secrets.filter((secret) => line.includes(secret)),
      });
    } finally {
      log.mockRestore();
    }
  }),
  check: (_, trace, model) =>
    differs("failure", "source-failures", observed(trace, "failure"), model) ??
    pass,
  calibrations: [
    {
      name: "password shown",
      law: "source-failures",
      history: { fixed: "multi-host URL with an encoded at sign" },
      corrupt: (trace, plan) =>
        trace.map((item) =>
          item.value && typeof item.value === "object"
            ? { ...item, value: { ...item.value, leaked: plan.secrets } }
            : item,
        ),
    },
  ],
});
