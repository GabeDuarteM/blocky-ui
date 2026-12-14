import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { layoutIssues } from "./usability";

const loss = fc.constantFrom(0, 0.5, 1, 1.25, 4, 20, 40);
const layout = fc.record({
  viewport: fc.integer({ min: 320, max: 1920 }),
  extra: fc.integer({ min: -50, max: 100 }),
  size: fc.constantFrom(1, 20, 40),
  cuts: fc.array(fc.record({ right: loss, bottom: loss }), { maxLength: 10 }),
});
const simultaneous = {
  viewport: 320,
  extra: 7,
  size: 20,
  cuts: [
    { right: 4, bottom: 0 },
    { right: 0, bottom: 1 },
    { right: 0, bottom: 20 },
  ],
};

oracleProperty({
  id: "dashboard-control-visibility",
  owns: ["scripts/bombadil/usability.ts#layoutIssues"],
  law: {
    statement:
      "Report horizontal page overflow and every control losing more than one CSS pixel in either dimension or disappearing entirely, even when several fail together.",
    authority:
      "The dashboard usability check allows vertical scrolling and one CSS pixel for browser rounding of intersection rectangles.",
    limits:
      "Rendered control rectangles after responsive layout settles. This cannot identify opaque overlays.",
  },
  histories: {
    arbitrary: layout,
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    fixed: [
      {
        name: "phone overflow with separate horizontal and vertical clips",
        history: simultaneous,
      },
      {
        name: "rounding on both axes",
        history: {
          viewport: 768,
          size: 20,
          extra: 0,
          cuts: [{ right: 1, bottom: 0.5 }],
        },
      },
      {
        name: "no visible area even within rounding tolerance",
        history: {
          viewport: 768,
          size: 1,
          extra: 0,
          cuts: [
            { right: 1, bottom: 0 },
            { right: 0, bottom: 1 },
          ],
        },
      },
      {
        name: "fractional crop",
        history: {
          viewport: 844,
          size: 40,
          extra: -2,
          cuts: [{ right: 0, bottom: 1.25 }],
        },
      },
    ],
    states: ["fully hidden"],
    constructed: [
      {
        name: "control hidden inside a panel",
        enters: ["fully hidden"],
        build: (input) => ({
          ...input,
          cuts: [...input.cuts.slice(1), { right: 40, bottom: 0 }],
        }),
      },
    ],
  },
  reached: ({ size, cuts }) =>
    cuts.some(({ right, bottom }) => right >= size || bottom >= size)
      ? ["fully hidden"]
      : [],
  model: ({ extra, size, cuts }) => ({
    overflow: Math.max(extra, 0),
    labels: cuts.flatMap(({ right, bottom }, i) =>
      Math.max(right, bottom) > 1 || Math.max(right, bottom) >= size
        ? [`control ${i}`]
        : [],
    ),
  }),
  driver: ({ viewport, extra, size, cuts }, observe) => {
    const controls = cuts.map(({ right, bottom }, i) => ({
      label: `control ${i}`,
      bounds: { width: size, height: size },
      visible: {
        width: Math.max(0, size - right),
        height: Math.max(0, size - bottom),
      },
    }));
    try {
      const { overflow, clipped } = layoutIssues(
        viewport,
        viewport + extra,
        controls,
      );
      observe("layout", {
        overflow,
        labels: clipped.map((item) => item.label),
      });
    } catch (error) {
      observe("layout", String(error));
    }
  },
  check: (_, trace, model) =>
    differs("layout", "dashboard-control-visibility", trace[0]?.value, model) ??
    pass,
  calibrations: [
    {
      name: "only report the first clip",
      law: "dashboard-control-visibility",
      history: {
        fixed: "phone overflow with separate horizontal and vertical clips",
      },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value: { overflow: 7, labels: ["control 0"] },
        })),
    },
  ],
});
