import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { NextRequest } from "next/server";
import { afterAll, vi } from "vitest";
import { DEMO_SERVER_COUNT_HEADER, DEMO_VISITOR_HEADER } from "~/demo/config";

vi.hoisted(function useDemoMode() {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("BLOCKY_UI_CONFIG", "");
  vi.stubEnv("DEMO_MODE", "true");
});
afterAll(() => vi.unstubAllEnvs());

type Step =
  | { type: "enable"; visitor: string; serverIds: string[] }
  | {
      type: "disable";
      visitor: string;
      serverIds: string[];
      seconds: number;
      groups: string[];
    }
  | { type: "wait"; seconds: number };

const visitors = ["ana", "ben"];
const allServers = ["default", "demo-2"];
const visitor = fc.constantFrom(...visitors);
const targets = fc.subarray(allServers, { minLength: 1 });
const steps = fc.array(
  fc.oneof(
    fc.record({
      type: fc.constant("enable" as const),
      visitor,
      serverIds: targets,
    }),
    fc.record({
      type: fc.constant("disable" as const),
      visitor,
      serverIds: targets,
      seconds: fc.constantFrom(0, 1, 60, 300),
      groups: fc.subarray(["ads", "malware"]),
    }),
    fc.record({
      type: fc.constant("wait" as const),
      seconds: fc.integer({ min: 1, max: 400 }),
    }),
  ),
  { minLength: 1, maxLength: 6 },
);

function unavailable(): never {
  throw new Error("Demo mode must not use the network or WebAssembly");
}

async function call(
  visitorId: string,
  procedure: string,
  input: Record<string, unknown>,
  method: "GET" | "POST",
) {
  const route = await import("~/app/api/trpc/[trpc]/route");
  const url = new URL(`http://localhost/api/trpc/servers.${procedure}`);
  const body = JSON.stringify({ json: input });
  if (method === "GET") {
    url.searchParams.set("input", body);
  }
  const response = await route[method](
    new NextRequest(url, {
      method,
      headers: {
        "content-type": "application/json",
        [DEMO_SERVER_COUNT_HEADER]: "2",
        [DEMO_VISITOR_HEADER]: visitorId,
      },
      body: method === "POST" ? body : undefined,
    }),
  );
  return (await response.json()).result?.data.json;
}

oracleProperty({
  id: "demo-blocking",
  owns: [
    "src/mocks/handlers.ts",
    "src/server/demo.ts",
    "src/app/api/trpc/[trpc]/route.ts",
  ],
  law: {
    statement:
      "Each demo server keeps its own blocking state for each visitor. A pause ends at its original deadline however often it is read, and a pause without a duration lasts until blocking is enabled. The API answers without contacting a network or compiling WebAssembly.",
    authority:
      "Blocky's blocking API, the demo page's independent servers, the public demo being one deployment shared by everyone who opens it, and CPUs where the JavaScript runtime cannot compile SIMD WebAssembly.",
    limits: "Two visitors, two demo servers and whole-second waits.",
  },
  histories: {
    arbitrary: steps,
    fixedSeeds: [1],
    runs: 20,
    fixed: [
      {
        name: "disable one of two servers",
        history: [
          {
            type: "disable",
            visitor: "ana",
            serverIds: ["default"],
            seconds: 0,
            groups: [],
          },
        ],
      },
      {
        name: "status reads during a pause",
        history: [
          {
            type: "disable",
            visitor: "ana",
            serverIds: ["default"],
            seconds: 60,
            groups: [],
          },
          { type: "wait", seconds: 10 },
          { type: "wait", seconds: 10 },
          { type: "wait", seconds: 40 },
        ],
      },
    ],
  },
  model: (history: Step[]) => {
    let now = 0;
    const pauses = new Map<string, { end: number; groups: string[] }>();
    return history.map((step) => {
      if (step.type === "wait") {
        now += step.seconds;
      } else {
        for (const id of step.serverIds) {
          if (step.type === "enable") {
            pauses.delete(`${step.visitor} ${id}`);
          } else {
            pauses.set(`${step.visitor} ${id}`, {
              end: step.seconds ? now + step.seconds : Number.POSITIVE_INFINITY,
              groups: step.groups,
            });
          }
        }
      }
      return visitors.map((name) =>
        allServers.map((serverId) => {
          const pause = pauses.get(`${name} ${serverId}`);
          const paused = pause !== undefined && pause.end > now;
          return {
            serverId,
            success: true,
            data: {
              enabled: !paused,
              autoEnableInSec:
                paused && Number.isFinite(pause.end) ? pause.end - now : 0,
              disabledGroups: paused ? pause.groups : [],
            },
          };
        }),
      );
    });
  },
  driver: async (history, observe) => {
    let now = Date.UTC(2026, 0, 15);
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.stubGlobal("fetch", unavailable);
    vi.stubGlobal("WebAssembly", { ...WebAssembly, Module: unavailable });
    try {
      await Promise.all(
        visitors.map((name) =>
          call(
            name,
            "command",
            { serverIds: allServers, command: { action: "enable" } },
            "POST",
          ),
        ),
      );
      for (const step of history) {
        if (step.type === "wait") {
          now += step.seconds * 1000;
        } else {
          const command =
            step.type === "enable"
              ? { action: "enable" }
              : {
                  action: "disable",
                  duration: step.seconds ? `${step.seconds}s` : undefined,
                  groups: step.groups.join(",") || undefined,
                };
          // biome-ignore lint/performance/noAwaitInLoops: Each step depends on the state left by the previous one.
          await call(
            step.visitor,
            "command",
            { serverIds: step.serverIds, command },
            "POST",
          );
        }
        observe(
          step.type,
          await Promise.all(
            visitors.map((name) =>
              call(name, "blockingStatus", { serverIds: allServers }, "GET"),
            ),
          ),
        );
      }
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  },
  check: (_, trace, expected) =>
    differs(
      "status",
      "demo blocking",
      trace.map(({ value }) => value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "servers share one blocking state",
      law: "demo blocking",
      history: { fixed: "disable one of two servers" },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value: visitors.map((name) =>
            allServers.map((serverId) => ({
              serverId,
              success: true,
              data: {
                enabled: name !== "ana",
                autoEnableInSec: 0,
                disabledGroups: [],
              },
            })),
          ),
        })),
    },
    {
      name: "visitors share one blocking state",
      law: "demo blocking",
      history: { fixed: "disable one of two servers" },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value: visitors.map(() =>
            allServers.map((serverId) => ({
              serverId,
              success: true,
              data: {
                enabled: serverId !== "default",
                autoEnableInSec: 0,
                disabledGroups: [],
              },
            })),
          ),
        })),
    },
  ],
});
