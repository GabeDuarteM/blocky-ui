import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { legacyTestReports } from "./test-policy";

const titles = ["reads", "writes", "skips"];
const suiteNames = ["one", "two", "three"];
const plainSuite = "describe";
const suiteHeaders = [
  plainSuite,
  "suite.each([1])",
  "suite.each([1, 2])",
  "describe.skip",
  "describe.skipIf(true)",
];
const calls = ["it", "test", "it.skip", "it.each([1, 2])", "test.concurrent"];
const hookNames = [
  "beforeAll",
  "afterAll",
  "beforeEach",
  "afterEach",
  "aroundAll",
  "aroundEach",
  "test.afterEach",
];
const fileNames = ["a.test.ts", "b.test.tsx", "c.test.ts"];
const styles = ["inline", "titled", "named"] as const;
const shapes = ["assert", "promise", "detached", "empty"] as const;
const registrationLine = /^\s*(?:it|test)\b/u;

interface Test {
  title: number;
  value: number;
  style: (typeof styles)[number];
  shape: (typeof shapes)[number];
  call: number;
}
interface Scope {
  hooks: number[];
  tests: Test[];
}
interface SuiteFile {
  scopes: Scope[];
  names: number[];
  headers: number[];
  helpers: number[];
  spread: boolean;
}
type Files = (SuiteFile | undefined)[];
interface Place {
  file: number;
  scope: number;
}
type Op =
  | { kind: "remove"; test: number }
  | { kind: "edit"; test: number; value: number }
  | { kind: "reshape"; test: number; shape: Test["shape"] }
  | { kind: "retitle"; test: number; title: number }
  | { kind: "move" | "copy"; test: number; to: Place }
  | { kind: "add"; to: Place; item: Test }
  | { kind: "hook"; to: Place; hook: number }
  | { kind: "helper"; file: number; helper: number }
  | { kind: "rename"; file: number; suite: number; name: number }
  | { kind: "header"; file: number; suite: number; header: number }
  | { kind: "reformat" | "drop"; file: number };
interface History {
  base: SuiteFile[];
  ops: Op[];
}

const test = (
  title: number,
  value: number,
  { style = "inline", shape = "assert", call = 0 }: Partial<Test> = {},
): Test => ({ title, value, style, shape, call });
const scope = (tests: Test[] = [], hooks: number[] = []) => ({ hooks, tests });
const suiteFile = (scopes: Scope[] = [], helpers: number[] = []) => ({
  scopes: [0, 1, 2].map((index) => scopes[index] ?? scope()),
  names: [0, 1],
  headers: [0, 1],
  helpers,
  spread: false,
});

const testArbitrary = fc.record({
  title: fc.nat({ max: titles.length - 1 }),
  value: fc.nat({ max: 3 }),
  style: fc.constantFrom(...styles),
  shape: fc.constantFrom(...shapes),
  call: fc.nat({ max: calls.length - 1 }),
});
const placeArbitrary = fc.record({
  file: fc.nat({ max: 2 }),
  scope: fc.nat({ max: 2 }),
});
const fileArbitrary = fc.record({
  scopes: fc.array(
    fc.record({
      hooks: fc.uniqueArray(fc.nat({ max: hookNames.length - 1 }), {
        maxLength: 2,
      }),
      tests: fc.array(testArbitrary, { maxLength: 3 }),
    }),
    { minLength: 3, maxLength: 3 },
  ),
  names: fc.array(fc.nat({ max: 2 }), { minLength: 2, maxLength: 2 }),
  headers: fc.array(fc.nat({ max: suiteHeaders.length - 1 }), {
    minLength: 2,
    maxLength: 2,
  }),
  helpers: fc.uniqueArray(fc.nat({ max: 3 }), { maxLength: 2 }),
  spread: fc.boolean(),
});
const testIndex = fc.nat({ max: 20 });
const opArbitrary: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("remove"), test: testIndex }),
  fc.record({
    kind: fc.constant("edit"),
    test: testIndex,
    value: fc.nat({ max: 3 }),
  }),
  fc.record({
    kind: fc.constant("reshape"),
    test: testIndex,
    shape: fc.constantFrom(...shapes),
  }),
  fc.record({
    kind: fc.constant("retitle"),
    test: testIndex,
    title: fc.nat({ max: titles.length - 1 }),
  }),
  fc.record({
    kind: fc.constantFrom("move", "copy"),
    test: testIndex,
    to: placeArbitrary,
  }),
  fc.record({
    kind: fc.constant("add"),
    to: placeArbitrary,
    item: testArbitrary,
  }),
  fc.record({
    kind: fc.constant("hook"),
    to: placeArbitrary,
    hook: fc.nat({ max: hookNames.length - 1 }),
  }),
  fc.record({
    kind: fc.constant("helper"),
    file: fc.nat({ max: 2 }),
    helper: fc.nat({ max: 3 }),
  }),
  fc.record({
    kind: fc.constant("rename"),
    file: fc.nat({ max: 2 }),
    suite: fc.nat({ max: 1 }),
    name: fc.nat({ max: suiteNames.length - 1 }),
  }),
  fc.record({
    kind: fc.constant("header"),
    file: fc.nat({ max: 2 }),
    suite: fc.nat({ max: 1 }),
    header: fc.nat({ max: suiteHeaders.length - 1 }),
  }),
  fc.record({
    kind: fc.constantFrom("reformat", "drop"),
    file: fc.nat({ max: 2 }),
  }),
);
const historyArbitrary: fc.Arbitrary<History> = fc.record({
  base: fc.array(fileArbitrary, { minLength: 2, maxLength: 2 }),
  ops: fc.array(opArbitrary, { maxLength: 6 }),
});

function toggle(values: number[], value: number) {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}

function apply(files: Files, op: Op) {
  const next = structuredClone(files);
  const located = next.flatMap(
    (suite) =>
      suite?.scopes.flatMap((current) =>
        current.tests.map((item, index) => ({ current, item, index })),
      ) ?? [],
  );
  const chosen =
    "test" in op && located.length > 0
      ? located[op.test % located.length]
      : undefined;
  const file = "file" in op ? next[op.file] : undefined;
  const scopeAt = (place: Place) => {
    const opened = next[place.file] ?? suiteFile();
    next[place.file] = opened;
    const target = opened.scopes[place.scope];
    if (!target) {
      throw new Error(`Missing scope ${place.scope}`);
    }
    return target;
  };
  switch (op.kind) {
    case "remove":
      chosen?.current.tests.splice(chosen.index, 1);
      break;
    case "move":
      if (chosen) {
        chosen.current.tests.splice(chosen.index, 1);
        scopeAt(op.to).tests.push(chosen.item);
      }
      break;
    case "copy":
      if (chosen) {
        scopeAt(op.to).tests.push({ ...chosen.item });
      }
      break;
    case "edit":
      if (chosen) {
        chosen.item.value = op.value;
      }
      break;
    case "reshape":
      if (chosen) {
        chosen.item.shape = op.shape;
      }
      break;
    case "retitle":
      if (chosen) {
        chosen.item.title = op.title;
      }
      break;
    case "add":
      scopeAt(op.to).tests.push(op.item);
      break;
    case "hook": {
      const target = scopeAt(op.to);
      target.hooks = toggle(target.hooks, op.hook);
      break;
    }
    case "helper":
      if (file) {
        file.helpers = toggle(file.helpers, op.helper);
      }
      break;
    case "rename":
      if (file) {
        file.names[op.suite] = op.name;
      }
      break;
    case "header":
      if (file) {
        file.headers[op.suite] = op.header;
      }
      break;
    case "reformat":
      if (file) {
        file.spread = !file.spread;
      }
      break;
    case "drop":
      next[op.file] = undefined;
      break;
    default: {
      const unknown: never = op;
      throw new Error(`Unknown edit ${JSON.stringify(unknown)}`);
    }
  }
  return next;
}

function render(file: SuiteFile | undefined, jsx: boolean) {
  if (!file) {
    return;
  }
  const statement = ({ value, shape }: Test) => {
    const breakable = file.spread ? "\n      " : "";
    return {
      assert: `expect("${value}")${breakable}.toMatch(pattern${value});`,
      promise: `return Promise.resolve(${breakable}${value}n);`,
      detached: `return\n      Promise.resolve(${value}n);`,
      empty: "",
    }[shape];
  };
  const body = (item: Test) =>
    file.spread
      ? `() => {\n\n    ${statement(item)}\n\n  }`
      : `() => { ${statement(item)} }`;
  const tests = file.scopes.flatMap((current) => current.tests);
  const unique = (values: string[]) => [...new Set(values)];
  const block = ({ hooks, tests: scopeTests }: Scope) => [
    ...hooks.map((hook) => `${hookNames[hook]}(() => cleanup(${hook}));`),
    ...unique(
      scopeTests
        .filter(({ style }) => style === "named")
        .map(
          (item) => `const check${item.value}${item.shape} = ${body(item)};`,
        ),
    ),
    ...scopeTests.map((item) => {
      const title =
        item.style === "titled"
          ? `title${item.title}`
          : JSON.stringify(titles[item.title]);
      const run =
        item.style === "named" ? `check${item.value}${item.shape}` : body(item);
      return `${calls[item.call]}(${title}, ${run});`;
    }),
  ];
  const [root, one, two] = file.scopes.map(block);
  const [first, second] = file.names.map(
    (name, index) =>
      `${suiteHeaders[file.headers[index] ?? 0]}(${JSON.stringify(suiteNames[name])}`,
  );
  return [
    jsx ? "const element = <Example />;" : "",
    ...file.helpers.map((helper) => `const pattern${helper} = /${helper}/u;`),
    ...unique(
      tests
        .filter(({ style }) => style === "titled")
        .map((item) => `const title${item.title} = "${titles[item.title]}";`),
    ),
    ...(root ?? []),
    `${first}, () => {`,
    ...(one ?? []),
    "});",
    `${second}, function () {`,
    ...(two ?? []),
    "});",
  ].join(file.spread ? "\n\n" : "\n");
}

function entries(files: Files) {
  return files.flatMap((file, fileIndex) =>
    file
      ? file.scopes.flatMap(({ tests, hooks }, scopeIndex) =>
          tests.map((item) => {
            const header = suiteHeaders[file.headers[scopeIndex - 1] ?? -1];
            const around =
              scopeIndex === 0
                ? hooks
                : [
                    ...(file.scopes[0]?.hooks ?? []),
                    ...(header === plainSuite ? [] : [header]),
                    ...hooks,
                  ];
            const suite = suiteNames[file.names[scopeIndex - 1] ?? -1];
            const name = titles[item.title];
            // An empty callback has no value in it, only a named one shows the
            // value in the name of its constant.
            const shown =
              item.shape === "empty" && item.style !== "named"
                ? { ...item, value: undefined }
                : item;
            return {
              file: fileNames[fileIndex],
              key: suite === undefined ? name : `${suite} > ${name}`,
              content: JSON.stringify([shown, around]),
            };
          }),
        )
      : [],
  );
}

type Entry = ReturnType<typeof entries>[number];

function expectedReports(before: Files, after: Files) {
  const waiting = entries(before);
  const unmatched =
    (matches: (base: Entry, head: Entry) => boolean) => (head: Entry) => {
      const index = waiting.findIndex((base) => matches(base, head));
      if (index >= 0) {
        waiting.splice(index, 1);
      }
      return index < 0;
    };
  const local = entries(after)
    .filter(
      unmatched(
        (base, head) =>
          base.file === head.file &&
          base.key === head.key &&
          base.content === head.content,
      ),
    )
    .filter(
      unmatched(
        (base, head) =>
          base.file === head.file && base.content === head.content,
      ),
    );
  const remaining = local.filter(
    unmatched((base, head) => base.content === head.content),
  );
  return {
    reports: remaining.map(({ file, key }) => `${file}: ${key}`).toSorted(),
    crossed: remaining.length < local.length,
  };
}

function hooksChangedAroundTests(before: Files, after: Files) {
  return after.some((file, fileIndex) =>
    file?.scopes.some(
      ({ hooks, tests }, scopeIndex) =>
        tests.length > 0 &&
        before[fileIndex] !== undefined &&
        before[fileIndex]?.scopes[scopeIndex]?.hooks.join() !== hooks.join(),
    ),
  );
}

const scoped = (outer: number, inner: number) =>
  `const group = "inner";
function check() { expect(${outer}).toBe(${outer}); }
describe(group, () => {
  const check = () => { expect(${inner}).toBe(${inner}); };
  it("runs", check);
});
it("runs", check);`;
const shadowed = (value: number) =>
  `const check = () => { expect(${value}).toBe(${value}); };
function first(check) { it("first", check); }
const second = function (check) { it("second", check); };
const third = (check) => it("third", check);
function fourth({ check }) { it("fourth", check); }
for (const check of [run]) { it("fifth", check); }
const sixth = (check = run) => it("sixth", check);
it("outer", check);
it("cast", check as typeof check);
it("asserted", check!);
it("satisfied", check satisfies unknown);
it("angled", <typeof check>check);
type check = unknown;`;
// biome-ignore lint/style/noUnusedTemplateLiteral: as a plain string, the literal `${name}` in this test source trips noTemplateCurlyInString
const computedTitle = `\`\${name} twice\``;
const namedTitle = (title: string) =>
  `const name = \`${title}\`;\nit(name, run);\nit(${computedTitle}, run);`;
const tagged = (value: number) =>
  `const n = ${value};\nit.each\`a\n\${n}\`("tagged %s", run);`;
const bareConstant = (name: string) =>
  `let ${name};\nconst check = ${name};\nit("runs", check);`;
const tableHeaders = (header: string) =>
  `describe.each\`\n  ${header} | b\n  \${1} | \${2}\n\`("suite", ({ a }) => { it("runs", run); });
const each = it.each\`\n  ${header}\n  \${1}\n\`;
each("aliased %s", run);`;
const suites = (retry: number, params: string) =>
  `describe.each([A, B])("each", (${params}) => { it("runs", run); });
describe("options", { retry: ${retry} }, () => { it("runs", run); });`;
const aliases = (value: number) =>
  `import { describe as group, it as check, test } from "vitest";
const fixture = test.extend({ value: ${value} });
const onCi = check.runIf(true);
const todo = "planned";
check("imported", run);
fixture("extended", run);
onCi("factory", run);
check.todo(todo);
group("grouped", () => { check("nested", run); });
const helper = (title, body) => body;
helper("not a test", run);
import * as vitest from "vitest";
vitest.it("namespaced", run);
const { expect, it: destructured } = vitest;
destructured("destructured", run);
const { skip } = check;
skip("destructured modifier", run);
import { "test" as quoted } from "vitest";
quoted("quoted", run);
const skipped = check.skip;
const twice = skipped;
twice("twice", run);
test.extend({})("direct fixture", run);
test.override({}).suite("fixture suite", () => { it("inside", run); });`;
const fixtureSuite = (modifier: string) =>
  `import { test } from "vitest";
const fixture = test.extend({});
fixture.describe${modifier}("group", () => { fixture("runs", run); });`;
const fixtureHook = (value: number) =>
  `import { test } from "vitest";
const fixture = test.extend({});
fixture.afterEach(() => cleanup(${value}));
fixture("runs", run);`;
const aliasInputs = (value: number) =>
  `const rows = [${value}];
const each = it.each(rows);
each("row %i", run);
const enabled = ${value} > 0;
const onCi = it.runIf(enabled);
onCi("conditional", run);
const group = describe.skipIf(${value} > 1);
group("group", () => { it("runs", run); });`;
const notHooks = (value: number) =>
  `helpers.afterEach(() => cleanup(${value}));
describe.afterEach(() => cleanup(${value}));
test.afterEach.only(() => cleanup(${value}));
it("runs", run);`;
const renamedHook = (value: number) =>
  `import { beforeEach as setup } from "vitest";
setup(() => cleanup(${value}));
it("runs", run);`;
const importSource = (module: string) =>
  `import { it as check } from "${module}";\ncheck("runs", run);`;
const probes = [
  {
    name: "outer function",
    before: scoped(1, 2),
    after: scoped(3, 2),
    reports: ["runs"],
  },
  {
    name: "inner function",
    before: scoped(1, 2),
    after: scoped(1, 3),
    reports: ["inner > runs"],
  },
  {
    name: "local names shadow outer ones",
    before: shadowed(1),
    after: shadowed(2),
    reports: ["outer", "cast", "asserted", "satisfied", "angled"],
  },
  {
    name: "named title",
    before: namedTitle("reads"),
    after: namedTitle("writes"),
    reports: ["writes"],
  },
  {
    name: "hook function held in a constant",
    before:
      'function reset() { cleanup(1); }\nafterEach(reset);\nit("runs", run);',
    after:
      'function reset() { cleanup(2); }\nafterEach(reset);\nit("runs", run);',
    reports: ["runs"],
  },
  {
    name: "table held in a constant",
    before:
      'const rows = [1];\nconst alias = rows;\nit.each(rows)("reads %s", run);\nit.each(alias)("aliased %s", run);',
    after:
      'const rows = [1, 2, 3];\nconst alias = rows;\nit.each(rows)("reads %s", run);\nit.each(alias)("aliased %s", run);',
    reports: ["reads %s", "aliased %s"],
  },
  {
    name: "declarations at the edges and titles that are not plain strings",
    before: "",
    after: `it(first, run);
const first = "opening";
var name = "reads";
var name = "writes";
it(name, run);
it.todo("planned");
it(\`later\`);
it(null, run);
it(${computedTitle}, run);
const last = "closing";
it(last, run)`,
    reports: [
      "opening",
      "writes",
      "planned",
      "later",
      "null",
      computedTitle,
      "closing",
    ],
  },
  {
    name: "calls that look like registrations",
    before: "",
    after:
      'it.each(table);\nit(run);\nit.unknown("unknown", run);\nit["skip"]("computed", run);\nhelpers.it("member", run);\nafterEach.skip(run);\ndescribe("arrow", () => it("inside", run));\ntest.skip.each([1])("real", run);\nbeforeEach(() => it("in a hook", run));\nit();\nit(1);\ndescribe();\ndescribe("empty");\nconst onCi = it.runIf("CI");\nit.skipIf("local");\nit.each`n\n1`("tagged %s", run);\nconst skip = "only";\nit[skip]("dynamic", run);\nimport check from "./check";\ncheck("default", run);\ndescribe.skip("pending");\nconst aliased = it[skip];\naliased("aliased computed", run);\nconst first = second;\nconst second = first;\nfirst("cycle", run);\nit("cyclic", first);\nimport * as checks from "./checks";\nchecks.test("value", run);\nimport vitest from "vitest";\nvitest.it("default", run);\nconst [picked] = helpers;\npicked("picked", run);\nimport local = require("./local");\nlocal.it("required", run);',
    reports: [
      "arrow > inside",
      "real",
      "tagged %s",
      "computed",
      "run",
      "1",
      "cyclic",
    ],
  },
  {
    name: "constant in a tagged table",
    before: tagged(1),
    after: tagged(2),
    reports: ["tagged %s"],
  },
  {
    name: "constant set to a declaration without a value",
    before: bareConstant("first"),
    after: bareConstant("second"),
    reports: ["runs"],
  },
  {
    name: "tagged table headers",
    before: tableHeaders("a"),
    after: tableHeaders("c"),
    reports: ["suite > runs", "aliased %s"],
  },
  {
    name: "suite options and parameters",
    before: suites(1, "Provider"),
    after: suites(2, "_Provider, Provider = A"),
    reports: ["each > runs", "options > runs"],
  },
  {
    name: "renamed imports, aliases and fixtures in a new file",
    before: "",
    after: aliases(1),
    reports: [
      "imported",
      "extended",
      "factory",
      "planned",
      "grouped > nested",
      "namespaced",
      "destructured",
      "destructured modifier",
      "quoted",
      "twice",
      "direct fixture",
      "fixture suite > inside",
    ],
  },
  {
    name: "fixture change",
    before: aliases(1),
    after: aliases(2),
    reports: ["extended"],
  },
  {
    name: "inputs of aliased factories and suites",
    before: aliasInputs(1),
    after: aliasInputs(2),
    reports: ["row %i", "conditional", "group > runs"],
  },
  {
    name: "suite through a fixture",
    before: fixtureSuite(""),
    after: fixtureSuite(".skip"),
    reports: ["group > runs"],
  },
  {
    name: "hook through a fixture",
    before: fixtureHook(1),
    after: fixtureHook(2),
    reports: ["runs"],
  },
  {
    name: "calls that look like hooks",
    before: notHooks(1),
    after: notHooks(2),
    reports: [],
  },
  {
    name: "test function from another module",
    before: importSource("vitest"),
    after: importSource("./fixture"),
    reports: ["runs"],
  },
  {
    name: "wrapped in a suite imported from Vitest",
    before: 'it("runs", run);',
    after:
      'import { describe } from "vitest";\ndescribe("group", () => { it("runs", run); });',
    reports: [],
  },
  {
    name: "renamed hook",
    before: renamedHook(1),
    after: renamedHook(2),
    reports: ["runs"],
  },
];

oracleProperty({
  id: "legacy-test-deletions",
  owns: ["scripts/test-policy.ts#legacyTestReports"],
  law: {
    statement:
      "A branch may remove legacy tests or move them unchanged, and every test it adds or changes is reported. Tests registered through renamed imports, aliases and fixtures count. A test is its suite path and title, plus its syntax, the declaration of any argument or test function held in a constant, and the calls and hooks of the suites around it. Other constants, helpers and imports are free to change.",
    authority:
      "Contributing guide, oracle-first testing, following TanStack DB's unit-test ratchet (scripts/check-new-unit-tests.mjs).",
    limits:
      "Three files with a root scope and two suites, at most three tests and two hooks per scope at the base, and six edits.",
  },
  histories: {
    arbitrary: historyArbitrary,
    fixedSeeds: [1],
    runs: 50,
    bases: 3,
    fixed: [
      {
        name: "remove a test and the constant only it used",
        history: {
          base: [
            suiteFile([scope([test(0, 1), test(1, 2)])], [1, 2]),
            suiteFile(),
          ],
          ops: [
            { kind: "remove", test: 0 },
            { kind: "helper", file: 0, helper: 1 },
          ],
        },
      },
      {
        name: "delete only the assertion",
        history: {
          base: [suiteFile([scope([test(0, 1)])]), suiteFile()],
          ops: [{ kind: "reshape", test: 0, shape: "empty" }],
        },
      },
      {
        name: "newline after return detaches the promise",
        history: {
          base: [
            suiteFile([scope([test(0, 1, { shape: "promise" })])]),
            suiteFile(),
          ],
          ops: [
            { kind: "reformat", file: 0 },
            { kind: "reshape", test: 0, shape: "detached" },
          ],
        },
      },
      {
        name: "remove cleanup while keeping a test",
        history: {
          base: [
            suiteFile([scope([test(0, 1), test(1, 2)], [3])]),
            suiteFile(),
          ],
          ops: [
            { kind: "remove", test: 0 },
            { kind: "hook", to: { file: 0, scope: 0 }, hook: 3 },
          ],
        },
      },
      {
        name: "remove a test.afterEach cleanup while keeping a test",
        history: {
          base: [
            suiteFile([scope([test(0, 1), test(1, 2)], [6])]),
            suiteFile(),
          ],
          ops: [
            { kind: "remove", test: 0 },
            { kind: "hook", to: { file: 0, scope: 0 }, hook: 6 },
          ],
        },
      },
      {
        name: "add a row to a suite's table",
        history: {
          base: [
            suiteFile([scope(), scope(), scope([test(0, 1)])]),
            suiteFile(),
          ],
          ops: [{ kind: "header", file: 0, suite: 1, header: 2 }],
        },
      },
      {
        name: "wrap a test in a plain describe",
        history: {
          base: [suiteFile([scope([test(0, 1)])]), suiteFile()],
          ops: [{ kind: "move", test: 0, to: { file: 0, scope: 1 } }],
        },
      },
      {
        name: "remove the last test, then its cleanup",
        history: {
          base: [suiteFile([scope(), scope([test(0, 1)], [3])]), suiteFile()],
          ops: [
            { kind: "remove", test: 0 },
            { kind: "hook", to: { file: 0, scope: 1 }, hook: 3 },
          ],
        },
      },
      {
        name: "duplicate a case",
        history: {
          base: [suiteFile([scope([test(0, 1)])]), suiteFile()],
          ops: [{ kind: "copy", test: 0, to: { file: 0, scope: 0 } }],
        },
      },
      {
        name: "swap two cases",
        history: {
          base: [suiteFile([scope([test(0, 1), test(1, 2)])]), suiteFile()],
          ops: [{ kind: "move", test: 0, to: { file: 0, scope: 0 } }],
        },
      },
      {
        name: "move a test to a new file",
        history: {
          base: [
            suiteFile([scope([test(0, 1, { style: "titled", call: 3 })])]),
            suiteFile(),
          ],
          ops: [{ kind: "move", test: 0, to: { file: 2, scope: 0 } }],
        },
      },
      {
        name: "move a test under other hooks",
        history: {
          base: [
            suiteFile([scope(), scope([test(0, 1, { style: "named" })])]),
            suiteFile([scope(), scope(), scope([], [2])]),
          ],
          ops: [{ kind: "move", test: 0, to: { file: 1, scope: 2 } }],
        },
      },
      {
        name: "copy a test to another file",
        history: {
          base: [suiteFile([scope([test(0, 1)])]), suiteFile()],
          ops: [{ kind: "copy", test: 0, to: { file: 1, scope: 0 } }],
        },
      },
      {
        name: "rename a suite and reformat",
        history: {
          base: [
            suiteFile([scope(), scope([test(0, 1), test(0, 1)])]),
            suiteFile(),
          ],
          ops: [
            { kind: "rename", file: 0, suite: 0, name: 2 },
            { kind: "reformat", file: 0 },
          ],
        },
      },
      {
        name: "delete a file after moving its test",
        history: {
          base: [suiteFile([scope([test(0, 1)])]), suiteFile()],
          ops: [
            { kind: "move", test: 0, to: { file: 1, scope: 0 } },
            { kind: "drop", file: 0 },
          ],
        },
      },
    ],
    states: ["moved across files", "hooks changed around tests"],
    constructed: [
      {
        name: "move a test out of its file",
        enters: ["moved across files"],
        build: ({ base }) => {
          const [first = suiteFile(), second = suiteFile()] = base;
          const moving = {
            ...first,
            scopes: [scope([test(1, 3)]), ...first.scopes.slice(1)],
          };
          return {
            base: [moving, second],
            ops: [{ kind: "move", test: 0, to: { file: 2, scope: 0 } }],
          };
        },
      },
      {
        name: "add a hook above a test",
        enters: ["hooks changed around tests"],
        build: ({ base }) => {
          const [first = suiteFile(), second = suiteFile()] = base;
          const [root = scope(), ...rest] = first.scopes;
          const tested = {
            ...first,
            scopes: [
              scope([...root.tests.slice(0, 2), test(2, 0)], [0]),
              ...rest,
            ],
          };
          return {
            base: [tested, second],
            ops: [{ kind: "hook", to: { file: 0, scope: 0 }, hook: 5 }],
          };
        },
      },
    ],
  },
  resolve: ({ base, ops }) => {
    const states: Files[] = [[...base, undefined]];
    for (const op of ops) {
      const last = states.at(-1) ?? [];
      states.push(apply(last, op));
    }
    return states;
  },
  reached: (states) => {
    const [first = [], ...rest] = states;
    return [
      ...(rest.some((state) => expectedReports(first, state).crossed)
        ? ["moved across files"]
        : []),
      ...(rest.some((state) => hooksChangedAroundTests(first, state))
        ? ["hooks changed around tests"]
        : []),
    ];
  },
  model: (states) => {
    const [first = []] = states;
    return {
      steps: states.map((state) => ({
        reports: expectedReports(first, state).reports,
        located: true,
      })),
      probes: Object.fromEntries(
        probes.map(({ name, reports }) => [name, reports.toSorted()]),
      ),
    };
  },
  driver: (states, observe) => {
    const run = <T>(read: () => T) => {
      try {
        return read();
      } catch (error) {
        return String(error);
      }
    };
    const [first = []] = states;
    const before = first.map((file, index) => render(file, index === 1));
    observe(
      "steps",
      states.map((state) =>
        run(() => {
          const after = state.map((file, index) => render(file, index === 1));
          const reports = legacyTestReports(
            fileNames.map((file, index) => ({
              file,
              before: before[index],
              after: after[index],
            })),
          );
          return {
            reports: reports
              .map(({ file, key }) => `${file}: ${key}`)
              .toSorted(),
            located: reports.every(({ file, line }) =>
              registrationLine.test(
                after[fileNames.indexOf(file)]?.split("\n")[line - 1] ?? "",
              ),
            ),
          };
        }),
      ),
    );
    observe(
      "probes",
      Object.fromEntries(
        probes.map(({ name, before: prior, after: next }) => [
          name,
          run(() =>
            legacyTestReports([
              { file: "probe.test.ts", before: prior, after: next },
            ])
              .map(({ key }) => key)
              .toSorted(),
          ),
        ]),
      ),
    );
  },
  check: (_, trace, expected) => {
    const observed = (checkpoint: string) =>
      trace.find((item) => item.checkpoint === checkpoint)?.value;
    return (
      differs(
        "steps",
        "legacy-test-deletions",
        observed("steps"),
        expected.steps,
      ) ??
      differs(
        "probes",
        "legacy-test-deletions",
        observed("probes"),
        expected.probes,
      ) ??
      pass
    );
  },
  calibrations: [
    {
      name: "a moved test was reported",
      law: "legacy-test-deletions",
      history: { fixed: "move a test to a new file" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "steps"
            ? {
                ...item,
                value: [
                  { reports: [], located: true },
                  { reports: ["c.test.ts: reads"], located: true },
                ],
              }
            : item,
        ),
    },
    {
      name: "a changed assertion was accepted",
      law: "legacy-test-deletions",
      history: { fixed: "delete only the assertion" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "steps"
            ? {
                ...item,
                value: [0, 1].map(() => ({ reports: [], located: true })),
              }
            : item,
        ),
    },
    {
      name: "removed cleanup was accepted",
      law: "legacy-test-deletions",
      history: { fixed: "remove cleanup while keeping a test" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "steps"
            ? {
                ...item,
                value: [0, 1, 2].map(() => ({ reports: [], located: true })),
              }
            : item,
        ),
    },
  ],
});
