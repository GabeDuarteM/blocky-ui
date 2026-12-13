import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { reduceTrace } from "./trace";

const actions = {
  Wait: "Wait",
  Reload: "Reload",
  ScrollDown: { ScrollDown: { distance: 500 } },
  "Click submit": { Click: { fingerprint: { tag: "button", id: "submit" } } },
  "DoubleClick example": {
    DoubleClick: { fingerprint: { tag: "input", placeholder: "example" } },
  },
  "Click summary": { Click: { fingerprint: { tag: "summary" } } },
  malformed: {},
  incomplete: "Wait",
  "Click Next": {
    Click: {
      fingerprint: {
        tag: "button",
        accessible_name: " Next ",
        text_content: "2",
      },
    },
  },
  "Click option AAAA": {
    Click: {
      fingerprint: { tag: "div", role: "option", text_content: " AAAA " },
    },
  },
  "PressKey 13": { PressKey: { code: 13 } },
  'lookup("test")': { Custom: { name: "lookup", arguments: ["test"] } },
};

const loading = {
  navigation: 123,
  id: 1,
  region: "Chart filter",
  start: 50,
  ms: 1000,
  unfinished: true,
};
const step = fc.record({
  action: fc.constantFrom(
    "Wait",
    "Reload",
    "malformed",
    "incomplete",
    "ScrollDown",
    "Click submit",
    "DoubleClick example",
    "Click summary",
    "Click Next",
    "Click option AAAA",
    "PressKey 13",
    'lookup("test")',
  ),
  stale: fc.boolean(),
  busy: fc.boolean(),
  us: fc.integer({ min: 1, max: 90_000_000 }),
  failure: fc.boolean(),
  loading: fc.option(
    fc.record({
      navigation: fc.constantFrom<number>(123, 456),
      id: fc.integer({ min: 1, max: 3 }),
      region: fc.constantFrom<string>("Chart filter", "Query logs"),
      start: fc.integer({ min: 0, max: 500 }),
      ms: fc.integer({ min: 1000, max: 5000 }),
      unfinished: fc.boolean(),
    }),
  ),
});

const click = {
  action: "Click Next",
  loading: null,
  stale: false,
  busy: true,
  us: 2500,
  failure: false,
} as const;
const wait = {
  stale: false,
  action: "Wait",
  loading: null,
  busy: false,
  us: 3750,
  failure: true,
} as const;

oracleProperty({
  id: "bombadil-action-feedback",
  owns: [
    "scripts/bombadil/trace.ts#reduceTrace",
    "scripts/bombadil/trace.ts#describe",
    "scripts/bombadil/trace.ts#feedbackSchema",
  ],
  law: {
    statement:
      "Each action owns the time through its first idle snapshot with matching results before the next action. A history mismatch keeps an action pending, survives an interruption and explains property failures. Unsettled actions retain the minimum elapsed time observed before interruption or trace end, separate from completed samples. Report distinct controls, and report each error when it first appears or recurs after clearing, with its triggering action and state. Repeated property failures share their name even when snapshots differ. Preserve control events and identify actions that started while the prior snapshot was busy. Reject actions with no name and identify missing dashboard feedback. Each slow loading interval keeps its latest observation across actions, scoped to one navigation.",
    authority:
      "Bombadil trace --json state indices, action metadata and the dashboard feedback extractor.",
    limits:
      "Browser traces that begin with navigation. A driver failure replaces the next state and a time limit ends the trace normally.",
  },
  histories: {
    arbitrary: fc.array(step, { minLength: 1, maxLength: 10 }),
    fixedSeeds: [1],
    runs: 50,
    bases: 3,
    fixed: [
      {
        name: "one search across keys, then another after reload",
        history: [
          { ...click, loading },
          {
            ...click,
            action: "PressKey 13",
            loading: { ...loading, ms: 1100 },
          },
          { ...wait, loading: { ...loading, ms: 1238, unfinished: false } },
          {
            ...click,
            action: "Reload",
            loading: { ...loading, navigation: 456 },
          },
        ],
      },
      {
        name: "idle dashboard keeps stale rows through a reported violation",
        history: [
          { ...click, busy: false, stale: true },
          { ...wait, stale: true },
          wait,
        ],
      },
      {
        name: "missing dashboard feedback",
        history: [click, { ...wait, action: "incomplete" }],
      },
      {
        name: "malformed action cannot produce timings",
        history: [click, { ...click, action: "malformed" }],
      },
      {
        name: "busy click settles during a wait",
        history: [click, { ...wait, busy: true }, wait, wait],
      },
      {
        name: "time limit while a filter change is still busy",
        history: [
          { ...click, action: "Click option AAAA" },
          { ...wait, busy: true, us: 87_290_000, failure: false },
        ],
      },
      {
        name: "stale final result remains inspectable",
        history: [click, { ...wait, stale: true, failure: false }],
      },
      {
        name: "busy clicks interrupted and abandoned",
        history: [click, click],
      },
      {
        name: "error survives multiple snapshots, clears and recurs",
        history: [click, wait, wait, click, wait],
      },
      {
        name: "keyboard and custom actions",
        history: [
          { ...click, action: "PressKey 13" },
          { ...wait, action: 'lookup("test")' },
        ],
      },
    ],
    states: ["busy click"],
    constructed: [
      {
        name: "click opens an option",
        enters: ["busy click"],
        build: (steps) => [
          click,
          wait,
          { ...wait, action: "Click option AAAA" },
          ...steps.slice(0, 7),
        ],
      },
    ],
  },
  reached: (steps) =>
    steps.some((s) => s.busy && s.action === "Click Next")
      ? ["busy click"]
      : [],
  model: (steps) =>
    steps.map((_, end) => {
      const prefix = steps.slice(0, end + 1);
      const error = prefix.find(
        (input) =>
          input.action === "incomplete" || input.action === "malformed",
      );
      if (error?.action === "incomplete") {
        return "Missing dashboard feedback";
      }
      if (error) {
        return "invalid trace";
      }
      const samples: { action: string; ms: number }[] = [];
      const errors: string[] = [];
      const clicked = new Set<string>();
      const unfinished: typeof samples = [];
      for (const [i, s] of prefix.entries()) {
        if (s.action === "Click Next") {
          clicked.add("Next");
        }
        if (s.action === "Click option AAAA") {
          clicked.add("AAAA");
        }
        if (s.failure) {
          const prior = prefix.slice(0, i);
          const owner = prior.findLastIndex((item) => item.action !== "Wait");
          const active =
            owner >= 0 &&
            prior.slice(owner).every((item) => item.busy || item.stale);
          const label =
            s.action === "Wait" && active ? prior[owner]?.action : s.action;
          const previous = prefix[i - 1];
          if (!previous?.failure) {
            errors.push(`State ${i + 1} (${label}): offline`);
          }
          if (!previous?.failure || previous.stale !== s.stale) {
            errors.push(
              `State ${i + 1} (${label}): Property ready failed${s.stale ? ": wrong page" : ""}`,
            );
          }
        }
        if (s.action === "Wait") {
          continue;
        }
        const next = prefix.findIndex(
          (item, j) => j > i && item.action !== "Wait",
        );
        const window = prefix.slice(i, next < 0 ? undefined : next);
        const idle = window.findIndex((item) => !(item.busy || item.stale));
        const total = window
          .slice(0, idle < 0 ? undefined : idle + 1)
          .reduce((sum, item) => sum + item.us, 0);
        const results = idle < 0 ? unfinished : samples;
        results.push({
          action: s.action,
          ms: total / 1000,
          ...(idle < 0 && window.at(-1)?.stale
            ? { mismatch: "wrong page" }
            : {}),
        });
      }
      if (prefix.at(-1)?.failure) {
        errors.push(`State ${end + 2} (Click option AAAA): detached`);
      }
      const seen = clicked.has("Next") ? ["Next", "AAAA"] : ["Next"];
      const duringBusy = prefix
        .filter(
          (s, i) =>
            s.action !== "Wait" &&
            (prefix[i - 1]?.busy || prefix[i - 1]?.stale),
        )
        .map((s) => s.action);
      const observations = prefix
        .filter((s) => s.action === "Click Next")
        .map(() => ({ id: "Logs / Next", state: "enabled", event: "click" }));
      const waits = prefix.flatMap((s) => s.loading ?? []);
      const sameWait = (a: typeof loading, b: typeof loading) =>
        a.navigation === b.navigation && a.id === b.id;
      return {
        loading: waits
          .filter(
            (item, i) =>
              waits.findIndex((other) => sameWait(item, other)) === i,
          )
          .map((item) => waits.findLast((other) => sameWait(item, other))),
        samples,
        errors,
        unfinished,
        seen,
        clicked: [...clicked],
        duringBusy,
        observations,
      };
    }),
  driver: async (steps, observe) => {
    let timestamp = 1_000_000;
    const lines = [
      JSON.stringify({
        index: 0,
        metadata: {
          timestamp,
          action: null,
          snapshots: [
            {
              name: "feedback",
              value: { busy: false, errors: [], controls: ["Next"] },
            },
          ],
          violations: [],
        },
      }),
    ];
    const reports = steps.map((s, i) => {
      timestamp += s.us;
      const feedback = {
        busy: s.busy,
        loading: s.loading ? [s.loading] : [],
        errors: s.failure ? ["offline", "offline"] : [],
        controls: s.action === "Click Next" ? ["Next", "AAAA"] : [],
        observations:
          s.action === "Click Next"
            ? [{ id: "Logs / Next", state: "enabled", event: "click" }]
            : [],
      };
      lines.push(
        JSON.stringify({
          index: i + 1,
          metadata: {
            timestamp,
            action: actions[s.action],
            snapshots: [
              { name: "other", value: null },
              {
                name: "history",
                value: { mismatch: s.stale ? "wrong page" : "" },
              },
              {
                name: s.action === "incomplete" ? "unrelated" : "feedback",
                value: feedback,
              },
            ],
            violations: s.failure
              ? [{ name: "ready", violation: { time: timestamp } }]
              : [],
          },
        }),
      );
      const trailer = JSON.stringify({
        action: actions["Click option AAAA"],
        error: s.failure
          ? { kind: "failed", message: "detached" }
          : { kind: "time_limit" },
      });
      return reduceTrace([...lines, trailer]).catch((error) =>
        error instanceof Error && error.message === "Missing dashboard feedback"
          ? error.message
          : "invalid trace",
      );
    });
    for (const report of await Promise.all(reports)) {
      observe("report", report);
    }
  },
  check: (_, trace, expected) =>
    differs(
      "reports",
      "bombadil-action-feedback",
      trace.map((item) => item.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "busy click timed before it settled",
      law: "bombadil-action-feedback",
      history: { fixed: "busy click settles during a wait" },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value:
            typeof item.value === "object"
              ? { ...item.value, samples: [{ action: "Click Next", ms: 2.5 }] }
              : item.value,
        })),
    },
  ],
});
