import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import type { ArbitraryValue } from "../../src/test/oracles";
import { createLoadingTracker } from "./loading";

const panel = fc.constantFrom(null, "Logs", "Chart", "Loading");
const step = fc.record({
  after: fc.constantFrom(0, 0.25, 12.5, 400, 599.75, 600, 999.75, 1000, 1200.5),
  visible: fc.option(fc.tuple(panel, panel), { freq: 3 }),
});
type Step = ArbitraryValue<typeof step>;
const read = (after: Step["after"] = 0) => ({ after, visible: null });
const overlap: Step[] = [
  { after: 12.5, visible: ["Loading", null] },
  { after: 400, visible: ["Logs", "Logs"] },
  read(599.75),
  read(0.25),
  read(400),
  { after: 0.25, visible: [null, "Chart"] },
  read(),
  { after: 0, visible: ["Logs", null] },
  { after: 1000, visible: [null, null] },
  read(),
  read(),
];

oracleProperty({
  id: "continuous-panel-loading",
  owns: ["scripts/bombadil/loading.ts#createLoadingTracker"],
  law: {
    statement:
      "Valid observations and reads must succeed. Each uninterrupted appearance of a panel has one ID and start time across actions and label changes. At or above the budget, each read reports its elapsed time and latest label until the first read after disappearance includes its final duration once.",
    authority: "Dashboard QA loading budget per visible panel.",
    limits: "Monotonic page times in milliseconds and stable panel keys.",
  },
  histories: {
    arbitrary: fc.array(step, { minLength: 1, maxLength: 20 }),
    fixedSeeds: [1],
    runs: 50,
    bases: 3,
    fixed: [
      {
        name: "independent panels across actions and relabeling",
        history: overlap,
      },
      {
        name: "consecutive fast panels never combine or round up",
        history: [
          { after: 0, visible: ["Logs", null] },
          { after: 999.75, visible: [null, "Logs"] },
          { after: 999.75, visible: [null, null] },
          read(1000),
        ],
      },
    ],
    states: ["overlapping panels"],
    constructed: [
      {
        name: "both panels active before further actions",
        enters: ["overlapping panels"],
        build: (steps) => [
          ...overlap.slice(0, 5),
          ...steps.slice(0, 14),
          read(),
        ],
      },
    ],
  },
  reached: (steps) =>
    steps.some(({ visible }) => visible?.every(Boolean))
      ? ["overlapping panels"]
      : [],
  model: (steps) => {
    const frames: { at: number; labels: (string | null)[] }[] = [];
    let now = 0;
    let lastRead = 0;
    return steps.map(({ after, visible }) => {
      now += after;
      if (visible) {
        frames.push({ at: now, labels: visible });
        return null;
      }
      let id = 0;
      const waits = frames.flatMap(({ at: start, labels }, index) =>
        labels.flatMap((label, key) => {
          if (!label || frames[index - 1]?.labels[key]) {
            return [];
          }
          id += 1;
          const end = frames.findIndex(
            (frame, i) => i > index && !frame.labels[key],
          );
          const ms = (frames[end]?.at ?? now) - start;
          if ((end >= 0 && end < lastRead) || ms < 1000) {
            return [];
          }
          const region = frames.at(end < 0 ? -1 : end - 1)?.labels[key];
          return [{ id, region, start, ms, unfinished: end < 0 }];
        }),
      );
      lastRead = frames.length;
      return waits;
    });
  },
  driver: (steps, observe) => {
    try {
      const tracker = createLoadingTracker<number>(1000);
      let now = 0;
      for (const { after, visible } of steps) {
        now += after;
        if (visible) {
          const panels = new Map<number, string>();
          for (const [key, name] of visible.entries()) {
            if (name) {
              panels.set(key, name);
            }
          }
          observe("observe", tracker.observe(now, panels) ?? null);
        } else {
          observe(
            "read",
            tracker.read(now).sort((a, b) => a.id - b.id),
          );
        }
      }
    } catch (error) {
      observe("error", String(error));
    }
  },
  check: (_, trace, expected) =>
    differs(
      "waits",
      "continuous-panel-loading",
      trace.map((item) => item.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "an action reset a still-loading panel",
      law: "continuous-panel-loading",
      history: { fixed: "independent panels across actions and relabeling" },
      corrupt: (trace) =>
        trace.map((item, index) =>
          index === 3 ? { ...item, value: [] } : item,
        ),
    },
  ],
});
