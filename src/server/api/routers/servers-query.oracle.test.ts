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
  fc.string({ unit: "grapheme", maxLength: 2048 }),
);

function fits(query: string) {
  const labels = query.split(".");
  if (labels.at(-1) === "") {
    labels.pop();
  }
  if (query === ".") {
    return true;
  }
  const sizes = labels.map((part) => Buffer.byteLength(part));
  return (
    query.trim() !== "" &&
    sizes.every((bytes) => bytes >= 1 && bytes <= 63) &&
    sizes.reduce((total, bytes) => total + bytes + 1, 1) <= 255
  );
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
      "Reject blank input. Forward the name unchanged for a root query or nonempty labels of at most 63 UTF-8 bytes within 255 bytes on the wire. Otherwise return BAD_REQUEST without contacting Blocky.",
    authority:
      "RFC 1035 sections 2.3.4 and 3.1, RFC 2181 section 11, and the Query Tool malformed input and valid query controls.",
    limits: "One available Blocky server, A records, literal dot separators.",
  },
  histories: {
    arbitrary,
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    fixed: [
      { name: "extra trailing dot", history: "not a domain.." },
      { name: "64 byte label", history: `${"a".repeat(64)}.internal.net` },
      { name: "2048 characters", history: "z".repeat(2048) },
    ],
    states: ["forwarded", "rejected"],
    constructed: [
      ...cases("forwarded", {
        root: ".",
        "single label": "nas",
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
        "64 bytes in 32 characters": "é".repeat(32),
        "256 bytes on the wire": `${longestName}x`,
        "multibyte name over limit": `${longestName.slice(0, -1)}é`,
      }),
    ],
  },
  reached: (query) => [fits(query) ? "forwarded" : "rejected"],
  model: (query) =>
    fits(query)
      ? { status: "ok", requests: [{ query, type: "A" }] }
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
