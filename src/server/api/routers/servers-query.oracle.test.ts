import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { TRPCError } from "@trpc/server";
import fc from "fast-check";
import { afterAll, vi } from "vitest";
import { createTRPCContext } from "~/server/api/trpc";

vi.hoisted(function skipDevelopmentDelay() {
  vi.stubEnv("NODE_ENV", "production");
});
afterAll(() => vi.unstubAllEnvs());
vi.mock("~/env", () => ({
  env: { BLOCKY_API_URL: "http://blocky.test", DEMO_MODE: false },
}));

const label = fc.oneof(
  fc.constantFrom("a\\.", "\\046", "\\\\", "\\é", "\\1", "\\12", "\\"),
  fc.constantFrom("nas", "_tcp", "é", "😀", "   ", "192.0.2.1", "2001:db8::1"),
  fc
    .constantFrom(0, 1, 62, 63, 64, 65, 2047, 2048, 2049)
    .map((size) => "x".repeat(size)),
);
const names = fc
  .tuple(fc.array(label, { maxLength: 7 }), fc.boolean())
  .map(([parts, absolute]) => parts.join(".") + (absolute ? "." : ""));
const arbitrary = fc.oneof(
  names,
  fc
    .tuple(
      fc.constantFrom("é", "漢", "😀"),
      fc.integer({ min: 1, max: 8 }),
      fc.boolean(),
    )
    .map(
      ([prefix, count, absolute]) =>
        prefix + "\\".repeat(count) + (absolute ? "." : ""),
    ),
  fc.string({ unit: "grapheme", maxLength: 2048 }),
);

function fits(query: string) {
  if (query === ".") {
    return true;
  }
  const bytes = Buffer.from(query);
  const sizes: number[] = [];
  let length = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 46) {
      sizes.push(length);
      length = 0;
      continue;
    }
    if (bytes[i] === 92) {
      const digits = bytes.subarray(i + 1, i + 4);
      i +=
        digits.length === 3 && digits.every((byte) => byte >= 48 && byte <= 57)
          ? 3
          : 1;
    }
    length += 1;
  }
  if (length) {
    sizes.push(length);
  }
  return (
    query.trim() !== "" &&
    sizes.every((size) => size >= 1 && size <= 63) &&
    sizes.reduce((total, size) => total + size + 1, 1) <= 255
  );
}

function expectedQuery(query: string) {
  const end = query.endsWith(".") ? query.length - 1 : query.length;
  let start = end;
  while (query[start - 1] === "\\") {
    start -= 1;
  }
  if (start === end || start === 0 || query.charCodeAt(start - 1) <= 127) {
    return query;
  }
  const count = end - start;
  const slashes = "\\092".repeat(Math.floor(count / 2));
  const dot = count % 2 ? "\\046" : query.slice(end);
  return query.slice(0, start) + slashes + dot;
}

const longestName = `${"a".repeat(63)}.`.repeat(3) + "b".repeat(61);

function cases(
  state: "forwarded" | "rejected",
  queries: Record<string, string>,
) {
  return Object.entries(queries).map(([name, query]) => ({
    name,
    build: () => query,
    enters: [state],
  }));
}

oracleProperty({
  id: "dns-query-names",
  owns: ["src/lib/dns-name.ts", "src/server/api/routers/servers.ts"],
  law: {
    statement:
      "Forward the root or nonblank names with nonempty labels of at most 63 decoded bytes within 255 wire bytes. Only unescaped dots separate labels. Preserve the spelling except for decimal escapes protecting a terminal dot or backslash after Unicode. Otherwise return BAD_REQUEST without contacting Blocky.",
    authority:
      "RFC 1035 sections 2.3.4, 3.1 and 5.1, Blocky v0.35.0 Query and miekg/dns v1.1.73 PackDomainName.",
    limits: "One available Blocky server, A records.",
  },
  histories: {
    arbitrary,
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    fixed: [
      { name: "escaped dot before a separator", history: "a\\..example" },
      { name: "decimal dot before a separator", history: "a\\046.example" },
      {
        name: "escaped dot after Unicode keeps the final label",
        history: "case4.é\\.",
      },
      { name: "escaped backslash after Unicode", history: "case3.é\\\\" },
      { name: "extra trailing dot", history: "not a domain.." },
      { name: "64 byte label", history: `${"a".repeat(64)}.internal.net` },
      { name: "2048 characters", history: "z".repeat(2048) },
    ],
    states: ["forwarded", "rejected"],
    constructed: [
      ...cases("forwarded", {
        root: ".",
        "single label": "nas",
        "escaped final dot": "a\\.",
        "backslash before the implicit final dot": "a\\",
        "escaped backslash then separator": "a\\\\.example",
        "63 decimal escapes": "\\046".repeat(63),
        "escaped multibyte character": `${"é".repeat(30)}\\éx`,
        "escaped byte at the name limit": `${longestName.slice(0, -1)}\\046`,
        "fully qualified": "Qa.Internal.NET.",
        IPv4: "192.0.2.1",
        IPv6: "2001:db8::1",
        "service name": "_srv._tcp.exámple",
        emoji: "😀.internal.net",
        "63 byte label": `${"é".repeat(31)}x`,
        "255 bytes on the wire": longestName,
        "255 bytes with final dot": `${longestName}.`,
      }),
      ...cases("rejected", {
        empty: "",
        whitespace: "   ",
        "leading dot": ".test",
        "missing label": "a..b",
        "two separators after a backslash": "a\\\\..example",
        "64 decimal escapes": "\\046".repeat(64),
        "escaped dot over the label limit": `${"b".repeat(63)}\\.`,
        "two digits are not a decimal escape": `${"b".repeat(62)}\\12`,
        "64 bytes in 32 characters": "é".repeat(32),
        "256 bytes on the wire": `${longestName}x`,
        "multibyte name over limit": `${longestName.slice(0, -1)}é`,
      }),
    ],
  },
  reached: (query) => [fits(query) ? "forwarded" : "rejected"],
  model: (query) =>
    fits(query)
      ? { status: "ok", requests: [{ query: expectedQuery(query), type: "A" }] }
      : { status: "BAD_REQUEST", requests: [] },
  driver: async (query, observe) => {
    const requests: unknown[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      requests.push(await request.json());
      return Response.json({
        reason: "RESOLVED",
        responseType: "RESOLVED",
        response: "",
        returnCode: "NOERROR",
      });
    });
    try {
      const { serversRouter } = await import("./servers");
      const ctx = await createTRPCContext({ headers: new Headers() });
      const caller = serversRouter.createCaller(ctx);
      const [result] = await caller.query({
        serverIds: ["default"],
        query,
        type: "A",
      });
      observe("query", { status: result?.success ? "ok" : "failed", requests });
    } catch (error) {
      observe("query", {
        status: error instanceof TRPCError ? error.code : String(error),
        requests,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) =>
    differs("query", "validation", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "reject after forwarding",
      history: { fixed: "extra trailing dot" },
      law: "validation",
      corrupt: () => [
        {
          checkpoint: "query",
          value: {
            status: "BAD_REQUEST",
            requests: [{ query: "not a domain..", type: "A" }],
          },
        },
      ],
    },
    {
      name: "reject a local name",
      history: { constructed: "single label" },
      law: "validation",
      corrupt: () => [
        { checkpoint: "query", value: { status: "BAD_REQUEST", requests: [] } },
      ],
    },
  ],
});
