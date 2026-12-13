import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { legacyTestEdit } from "./test-policy";

const suite = fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 6 });

function render(cases: number[], imports: string, callback: string) {
  const tests = cases.map((value) => {
    const body = value === 0 ? "" : `expect(run()).toBe(${value});`;
    return `it("checks the result", () => { ${body} });`;
  });
  return `import { ${imports} } from "vitest";
process.env.TZ = "UTC";
const element = <Example />;
describe.todo("future suite");
describe.each(data)("result", ${callback} {\n${tests.join("\n")}\n});`;
}

oracleProperty({
  id: "legacy-test-deletions",
  owns: [
    "scripts/test-policy.ts#legacyTestEdit",
    "scripts/test-policy.ts#firstEdit",
    "scripts/test-policy.ts#statements",
    "scripts/test-policy.ts#callOf",
    "scripts/test-policy.ts#syntaxKey",
  ],
  law: {
    statement:
      "A legacy suite can only lose whole tests and unused imports. Its remaining tests stay in order and in the same suite.",
    authority: "Contributing guide, oracle-first testing.",
    limits:
      "Parameterized suites with repeated titles and at most six original cases.",
  },
  histories: {
    arbitrary: fc.record({ before: suite, after: suite }),
    fixedSeeds: [1],
    runs: 50,
    bases: 3,
    fixed: [
      {
        name: "newline after return detaches the promise",
        history: { before: [1], after: [1] },
      },
      {
        name: "delete one case",
        history: { before: [1, 2, 1], after: [1, 1] },
      },
      {
        name: "delete only the assertion",
        history: { before: [1], after: [0] },
      },
      {
        name: "remove cleanup while keeping a test",
        history: { before: [1, 2], after: [2] },
      },
      { name: "duplicate a case", history: { before: [1], after: [1, 1] } },
      { name: "swap two cases", history: { before: [1, 2], after: [2, 1] } },
    ],
    states: ["partial removal"],
    constructed: [
      {
        name: "remove a middle case",
        enters: ["partial removal"],
        build: ({ before }) => {
          const rest = before.slice(0, 3);
          return { before: [1, 2, 3, ...rest], after: [1, 3, ...rest] };
        },
      },
    ],
  },
  reached: ({ before, after }) =>
    after.length > 0 && after.length < before.length ? ["partial removal"] : [],
  model: ({ before, after }) => {
    const subsets: number[][] = [[]];
    for (const value of before) {
      subsets.push(...subsets.map((cases) => [...cases, value]));
    }
    const deletion = subsets.some((cases) => cases.join() === after.join());
    return {
      removeUnusedImport: deletion,
      functionSuite: deletion,
      changeImport: false,
      appendImport: false,
      changeSuite: false,
      addSideEffect: false,
      removeCleanup: false,
      keepCleanup: deletion,
      removeWholeSuite: true,
      detachPromise: false,
      wrapPromise: true,
    };
  },
  driver: ({ before, after }, observe) => {
    const imports = "describe, it, expect";
    const original = render(before, `${imports}, vi`, "() =>");
    const updated = render(after, imports, "() =>");
    const promise = (afterReturn: string, beforeValue = "") =>
      `it("checks", () => { return${afterReturn}Promise.resolve(${beforeValue}${before.length}n); });`;
    const withCleanup = (text: string) =>
      text.replace("() => {\n", "() => {\nafterEach(cleanup);\n");
    const allowed = (next: string, prior = original) => {
      try {
        const line = legacyTestEdit("example.test.tsx", prior, next);
        if (line !== undefined && (!Number.isInteger(line) || line < 1)) {
          return "missing diagnostic location";
        }
        return line === undefined;
      } catch (error) {
        return String(error);
      }
    };
    observe("accepted", {
      detachPromise: allowed(promise("\n"), promise(" ")),
      wrapPromise: allowed(promise(" ", "\n"), promise(" ")),
      removeUnusedImport: allowed(updated),
      functionSuite: allowed(
        render(after, imports, "function ()"),
        render(before, imports, "function ()"),
      ),
      changeImport: allowed(
        render(after, "describe, test as it, expect", "() =>"),
      ),
      appendImport: allowed(
        `${updated}\nimport { setup } from "./setup";`,
        updated,
      ),
      changeSuite: allowed(
        updated.replace("describe.each", "describe.skip.each"),
      ),
      addSideEffect: allowed(`import "./setup";\n${updated}`),
      removeCleanup: allowed(updated, withCleanup(original)),
      keepCleanup: allowed(withCleanup(updated), withCleanup(original)),
      removeWholeSuite: allowed(
        updated,
        `${updated}\ndescribe("old", () => { afterEach(cleanup); it("old", run); });`,
      ),
    });
  },
  check: (_, trace, allowed) =>
    differs("accepted", "legacy-test-deletions", trace[0]?.value, allowed) ??
    pass,
  calibrations: [
    {
      name: "an edit was accepted",
      law: "legacy-test-deletions",
      history: { fixed: "delete only the assertion" },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value: {
            detachPromise: false,
            wrapPromise: true,
            removeUnusedImport: true,
            functionSuite: true,
            changeImport: false,
            appendImport: false,
            changeSuite: false,
            addSideEffect: false,
            removeCleanup: false,
            keepCleanup: false,
            removeWholeSuite: true,
          },
        })),
    },
  ],
});
