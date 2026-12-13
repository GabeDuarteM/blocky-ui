import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import type { Observation } from "./coverage";
import { controlCoverage, scriptReport } from "./coverage";

const planned = ["Logs / Clear", "Chart / Clear", "Dashboard / Retry"];
const incidental = "Dashboard / Help";
const added = "Dashboard / New";
const interaction: fc.Arbitrary<Observation> = fc.record({
  id: fc.constantFrom(...planned, incidental, added),
  state: fc.constantFrom(
    "disabled",
    "enabled",
    "expanded=true",
    "expanded=false",
  ),
  event: fc.constantFrom("seen", "click", "keyboard", "input", "pointerdown"),
});
const retry = { id: "Dashboard / Retry", state: "enabled", event: "keyboard" };
const scenarios = [
  { name: "load", status: "passed" },
  { name: "query", status: "failed", reason: "HTTP 500" },
  { name: "retry", status: "skipped", reason: "not reached" },
];

function expected(history: Observation[]) {
  const unknown: string[] = [];
  const untouched: string[] = [];
  const notReached: string[] = [];
  const byId = new Map<string, Map<string, string[]>>();
  for (const id of [...planned, incidental]) {
    byId.set(id, new Map());
  }
  for (const { id, state, event } of history) {
    if (!byId.has(id)) {
      unknown.push(id);
      byId.set(id, new Map());
    }
    const states = byId.get(id);
    const events = states?.get(state) ?? [];
    if (event !== "seen" && !events.includes(event)) {
      events.push(event);
    }
    states?.set(state, events);
  }
  const controls = Array.from(byId, ([id, entries]) => {
    const states = Array.from(entries, ([state, events]) => ({
      state,
      events,
    }));
    let status = "interacted";
    if (!entries.size) {
      status = "not reached";
      if (planned.includes(id)) {
        notReached.push(id);
      }
    } else if (
      states.every((item) => item.state === "disabled" || !item.events.length)
    ) {
      if (entries.has("disabled") && entries.size === 1) {
        status = "disabled only";
      } else {
        status = "untouched";
        if (planned.includes(id)) {
          untouched.push(id);
        }
      }
    }
    return { id, status, states, required: planned.includes(id) };
  });
  const complete =
    unknown.length === 0 &&
    planned.every((id) =>
      history.some(
        (item) =>
          item.id === id && item.state !== "disabled" && item.event !== "seen",
      ),
    );
  return {
    controls,
    complete,
    unregistered: unknown,
    untouched,
    notReached,
    scenarios,
  };
}

oracleProperty({
  id: "dashboard-control-coverage",
  owns: [
    "scripts/bombadil/coverage.ts#controlCoverage",
    "scripts/bombadil/coverage.ts#scriptReport",
  ],
  law: {
    statement:
      "At every snapshot preserve scripted results and reasons, distinguish absent, disabled, untouched and exercised controls by scope and state, retain each event once and flag new controls. Complete coverage requires an enabled interaction with every required control and no unregistered controls. Incidental controls remain visible in the report.",
    authority:
      "The local dashboard coverage report combines Playwright input and Bombadil events across a setup.",
    limits: "Rendered control identities supplied by the browser inventory.",
  },
  histories: {
    arbitrary: fc.array(interaction, { maxLength: 15 }),
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    fixed: [
      {
        name: "each control exercised",
        history: planned.map((id) => ({ ...retry, id })),
      },
      {
        name: "all planned plus an unknown",
        history: [...planned, added].map((id) => ({ ...retry, id })),
      },
      { name: "no page rendered", history: [] },
      {
        name: "pointer lands on disabled retry",
        history: [
          ...planned.slice(0, 2).map((id) => ({ ...retry, id })),
          { ...retry, state: "disabled", event: "pointerdown" },
          { ...retry, event: "seen" },
        ],
      },
      {
        name: "keyboard retry after disabled",
        history: [
          { ...retry, event: "seen", state: "disabled" },
          { ...retry, event: "seen" },
          retry,
          retry,
        ],
      },
      {
        name: "same label in two panels",
        history: [
          { ...retry, id: "Logs / Clear", event: "click" },
          { ...retry, id: "Chart / Clear", event: "seen" },
        ],
      },
    ],
    states: ["unregistered"],
    constructed: [
      {
        name: "new control outside plan",
        enters: ["unregistered"],
        build: (history) => [...history.slice(1), { ...retry, id: added }],
      },
    ],
  },
  reached: (history) =>
    history.some((item) => item.id === added) ? ["unregistered"] : [],
  model: (history) =>
    Array.from({ length: history.length + 1 }, (_, i) =>
      expected(history.slice(0, i)),
    ),
  driver: (history, observe) => {
    for (let i = 0; i <= history.length; i += 1) {
      try {
        const report = scriptReport.parse({
          observations: history.slice(0, i),
          scenarios,
        });
        observe("coverage", {
          ...controlCoverage(
            [...planned, incidental],
            report.observations,
            planned,
          ),
          scenarios: report.scenarios,
        });
      } catch (error) {
        observe("coverage", String(error));
      }
    }
  },
  check: (_, trace, model) =>
    differs(
      "coverage",
      "dashboard-control-coverage",
      trace.map((item) => item.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "dropped keyboard retry",
      law: "dashboard-control-coverage",
      history: { fixed: "keyboard retry after disabled" },
      corrupt: (trace) =>
        trace.map((item, i) => (i > 2 ? (trace[2] ?? item) : item)),
    },
  ],
});
