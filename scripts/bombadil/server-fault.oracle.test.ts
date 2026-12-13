import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { faults, nextFault } from "./server-fault";

const history = fc.record({
  fault: fc.constantFrom(
    "http",
    "timeout",
    "response",
    "shortTimer",
    "holdCache",
    "holdBlocking",
    "holdQuery",
  ),
  requests: fc.array(fc.constantFrom("target", "peer", "status", "other"), {
    minLength: 1,
    maxLength: 12,
  }),
});

const cache = "/api/cache/flush";
const pause = "/api/blocking/disable?duration=5m";
const query = "/api/query";
const scenarios = {
  http: { server: "secondary", path: cache, action: "http" },
  timeout: { server: "secondary", path: pause, action: "timeout" },
  response: { server: "secondary", path: query, action: "response" },
  shortTimer: { server: "primary", path: pause, action: "shorten" },
  holdCache: { server: "primary", path: cache, action: "hold" },
  holdBlocking: {
    server: "secondary",
    path: "/api/blocking/disable?duration=0",
    action: "hold",
  },
  holdQuery: { server: "primary", path: query, action: "hold" },
};

oracleProperty({
  id: "blocky-fault",
  owns: [
    "scripts/bombadil/server-fault.ts#nextFault",
    "scripts/bombadil/server-fault.ts#faults",
  ],
  law: {
    statement:
      "Apply the planned fault to the first matching Blocky operation only. Other servers, status reads, unrelated operations and retries pass through.",
    authority:
      "The Bombadil failure and pending-control scenarios require the healthy peer to keep working and Retry to reach the original service.",
    limits: "One armed operation on the two synthetic Blocky servers.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    fixed: [
      {
        name: "retry reaches secondary after a cache failure",
        history: { fault: "http", requests: ["peer", "target", "target"] },
      },
      {
        name: "status polling before a timeout",
        history: {
          fault: "timeout",
          requests: ["status", "other", "target", "status", "target"],
        },
      },
      {
        name: "primary answer survives a malformed secondary response",
        history: {
          fault: "response",
          requests: ["peer", "target", "peer", "target"],
        },
      },
      {
        name: "no request to the intended service",
        history: { fault: "shortTimer", requests: ["peer", "other"] },
      },
    ],
    states: ["retry"],
    constructed: [
      {
        name: "repeat the operation around unrelated traffic",
        enters: ["retry"],
        build: (sample) => ({
          ...sample,
          requests: [
            "target" as const,
            ...sample.requests.slice(1, -1),
            "target" as const,
          ],
        }),
      },
    ],
  },
  reached: ({ requests }) =>
    requests.filter((step) => step === "target").length > 1 ? ["retry"] : [],
  model: ({ fault, requests }) =>
    requests.map((_, index) =>
      index === requests.indexOf("target") ? scenarios[fault].action : "pass",
    ),
  driver: ({ fault, requests }, observe) => {
    try {
      const route = nextFault(faults[fault]);
      const { server, path } = scenarios[fault];
      const peer = server === "primary" ? "secondary" : "primary";
      const urls = {
        target: path,
        peer: path,
        status: "/api/blocking/status",
        other: "/api/lists/refresh",
      };
      for (const step of requests) {
        observe(
          step,
          route(step === "peer" ? peer : server, urls[step]) ?? "pass",
        );
      }
    } catch (error) {
      observe("request failed", String(error));
    }
  },

  check: (_, trace, expected) =>
    differs(
      "service effects",
      "blocky-fault",
      trace.map((item) => item.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "retry failed again",
      law: "blocky-fault",
      history: { fixed: "retry reaches secondary after a cache failure" },
      corrupt: (trace) =>
        trace.map((item, index) =>
          index === 2 ? { ...item, value: "http" } : item,
        ),
    },
  ],
});
