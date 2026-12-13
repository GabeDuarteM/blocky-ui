import { parseForESLint } from "@typescript-eslint/parser";
import type {
  ImportBindingDefinition,
  ScopeManager,
} from "@typescript-eslint/scope-manager";
import { DefinitionType } from "@typescript-eslint/scope-manager";
import type { TSESTree } from "@typescript-eslint/types";

type Node = TSESTree.Node;
type Call = TSESTree.CallExpression;
type Role = "test" | "suite";

export interface LegacyTestFile {
  file: string;
  before?: string;
  after?: string;
}

interface Registration {
  file: string;
  key: string;
  source: string;
  line: number;
}

const roles = new Map<string, Role>([
  ["it", "test"],
  ["test", "test"],
  ["describe", "suite"],
  ["suite", "suite"],
]);

const hooks = new Set([
  "beforeAll",
  "afterAll",
  "beforeEach",
  "afterEach",
  "aroundAll",
  "aroundEach",
]);

const fixtures = new Set(["extend", "override", "scoped"]);

const factories = new Set(["each", "for", "runIf", "skipIf", ...fixtures]);

const modifiers = new Set([
  ...fixtures,
  "concurrent",
  "each",
  "fails",
  "for",
  "only",
  "runIf",
  "sequential",
  "shuffle",
  "skip",
  "skipIf",
  "todo",
]);

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && "type" in value;
}

function* childNodes(node: Node): Generator<Node> {
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) {
      if (isNode(child)) {
        yield child;
      }
    }
  }
}

function syntaxKey(value: unknown) {
  return JSON.stringify(value, (key, child: unknown) => {
    if (key === "loc" || key === "range" || typeof child === "bigint") {
      return;
    }
    return child;
  });
}

function memberName(computed: boolean, key: Node) {
  if (key.type === "Identifier" && !computed) {
    return key.name;
  }
  if (key.type === "Literal" && typeof key.value === "string") {
    return key.value;
  }
}

// The names a declared identifier reads from its initializer, so that
// `const { it: check } = vitest` reads `it`. Other patterns read nothing known.
function bindingNames(
  id: TSESTree.BindingName,
  name: TSESTree.Identifier,
): string[] | undefined {
  if (id === name) {
    return [];
  }
  if (id.type !== "ObjectPattern") {
    return;
  }
  for (const property of id.properties) {
    if (property.type === "Property" && property.value === name) {
      const key = memberName(property.computed, property.key);
      return key === undefined ? undefined : [key];
    }
  }
}

function calleeChain(callee: Node): {
  root: Node;
  names: string[];
  inputs: Node[][];
} {
  if (callee.type === "MemberExpression") {
    const name = memberName(callee.computed, callee.property);
    if (name !== undefined) {
      const chain = calleeChain(callee.object);
      return { ...chain, names: [...chain.names, name] };
    }
  }
  if (callee.type === "CallExpression") {
    const chain = calleeChain(callee.callee);
    return { ...chain, inputs: [...chain.inputs, callee.arguments] };
  }
  if (callee.type === "TaggedTemplateExpression") {
    const chain = calleeChain(callee.tag);
    return {
      ...chain,
      inputs: [...chain.inputs, [callee.quasi, ...callee.quasi.expressions]],
    };
  }
  return { root: callee, names: [], inputs: [] };
}

function unwrap(node: Node): Node {
  return node.type === "TSAsExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSTypeAssertion"
    ? unwrap(node.expression)
    : node;
}

interface Chain {
  path: string[];
  inputs: Node[][];
}

// A named import from any module can bring in the test API, as fixture modules
// do, but only Vitest's own namespace import can. Any other module counts as an
// input, so switching where a test function comes from changes its tests.
function importedChain({
  node,
  parent,
}: ImportBindingDefinition): Chain | undefined {
  if (parent.type !== "ImportDeclaration") {
    return;
  }
  const { source } = parent;
  const vitest = source.value === "vitest";
  if (node.type === "ImportSpecifier") {
    const { imported } = node;
    return {
      path: [imported.type === "Identifier" ? imported.name : imported.value],
      inputs: vitest ? [] : [[source]],
    };
  }
  if (node.type === "ImportNamespaceSpecifier" && vitest) {
    return { path: [], inputs: [] };
  }
}

function scopeOf(scopeManager: ScopeManager) {
  const definitions = new Map(
    scopeManager.scopes.flatMap((scope) =>
      scope.references.map(
        (reference) =>
          [
            reference.identifier,
            reference.resolved?.defs.findLast(
              (definition) => definition.type !== DefinitionType.Type,
            ),
          ] as const,
      ),
    ),
  );

  function resolve(node: Node, seen = new Set<Node>()): Node {
    const value = unwrap(node);
    const definition =
      value.type === "Identifier" ? definitions.get(value) : undefined;
    switch (definition?.type) {
      case DefinitionType.Variable: {
        const { init } = definition.node;
        if (!init || seen.has(init)) {
          return value;
        }
        seen.add(init);
        return resolve(init, seen);
      }
      case DefinitionType.FunctionName:
        return definition.node;
      default:
        return value;
    }
  }

  function originOf(root: Node, seen: Set<Node>): Chain | undefined {
    if (root.type !== "Identifier") {
      return;
    }
    const definition = definitions.get(root);
    switch (definition?.type) {
      case undefined:
        return { path: [root.name], inputs: [] };
      case DefinitionType.ImportBinding:
        return importedChain(definition);
      case DefinitionType.Variable: {
        const { id, init } = definition.node;
        const names = bindingNames(id, definition.name);
        if (!(init && names) || seen.has(init)) {
          return;
        }
        seen.add(init);
        const origin = chainOf(unwrap(init), seen);
        return (
          origin && { path: [...origin.path, ...names], inputs: origin.inputs }
        );
      }
      default:
        return;
    }
  }

  function chainOf(callee: Node, seen = new Set<Node>()): Chain | undefined {
    const { root, names, inputs } = calleeChain(callee);
    const origin = originOf(root, seen);
    return (
      origin && {
        path: [...origin.path, ...names],
        inputs: [...origin.inputs, ...inputs],
      }
    );
  }

  return { resolve, chainOf };
}

type Scope = ReturnType<typeof scopeOf>;

function registrationOf(node: Node, scope: Scope) {
  if (node.type !== "CallExpression") {
    return;
  }
  const chain = scope.chainOf(node.callee);
  if (!chain) {
    return;
  }
  const [api = "", ...names] = chain.path;
  const base = roles.get(api);
  const role =
    base && names.some((name) => roles.get(name) === "suite") ? "suite" : base;
  const [title] = node.arguments;
  if (
    !(
      role &&
      title &&
      names.every((name) => modifiers.has(name) || roles.get(name) === "suite")
    ) ||
    (node.callee.type === "MemberExpression" &&
      factories.has(names.at(-1) ?? ""))
  ) {
    return;
  }
  return { role, call: node, title, chain };
}

function hookName([api = "", ...names]: string[]) {
  const hook = names.at(-1);
  if (hook === undefined) {
    return api;
  }
  if (
    roles.get(api) === "test" &&
    names.slice(0, -1).every((name) => fixtures.has(name))
  ) {
    return hook;
  }
}

function hookOf(node: Node, scope: Scope) {
  if (node.type !== "CallExpression") {
    return;
  }
  const chain = scope.chainOf(node.callee);
  if (!chain) {
    return;
  }
  if (hooks.has(hookName(chain.path) ?? "")) {
    return { call: node, chain };
  }
}

function registrations(file: string, text: string): Registration[] {
  const { ast: program, scopeManager } = parseForESLint(text, {
    filePath: file,
  });
  const scope = scopeOf(scopeManager);
  const { resolve } = scope;

  function titleOf(argument: Node) {
    const value = resolve(argument);
    if (value.type === "Literal" && typeof value.value === "string") {
      return value.value;
    }
    if (value.type === "TemplateLiteral" && value.expressions.length === 0) {
      return value.quasis.map((quasi) => quasi.value.cooked).join("");
    }
    return text.slice(...argument.range);
  }

  function syntaxOf({ call, chain }: { call: Call; chain: Chain }) {
    return [
      call,
      chain.path,
      [...chain.inputs, call.arguments].map((values) =>
        values.map((value) => resolve(value)),
      ),
    ];
  }

  function settingsOf(
    { call, title, chain }: { call: Call; title: Node; chain: Chain },
    callback?: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
  ) {
    const extras = call.arguments.filter(
      (argument) => argument !== title && argument !== callback,
    );
    return [
      ...chain.path.slice(1),
      ...[...chain.inputs.flat(), ...extras].map((value) => resolve(value)),
      ...(callback?.params ?? []),
    ];
  }

  function hooksOf(body: Node[]) {
    return body.flatMap((statement) => {
      const hook =
        statement.type === "ExpressionStatement"
          ? hookOf(statement.expression, scope)
          : undefined;
      return hook ? [syntaxOf(hook)] : [];
    });
  }

  const result: Registration[] = [];
  function visit(node: Node, path: string[], around: unknown[]) {
    if (hookOf(node, scope)) {
      return;
    }
    const found = registrationOf(node, scope);
    switch (found?.role) {
      case "suite": {
        const { call, title } = found;
        const callback = call.arguments.find(
          (argument) =>
            argument.type === "ArrowFunctionExpression" ||
            argument.type === "FunctionExpression",
        );
        const settings = settingsOf(found, callback);
        const inner =
          callback?.body.type === "BlockStatement"
            ? hooksOf(callback.body.body)
            : [];
        for (const argument of call.arguments) {
          visit(
            argument,
            [...path, titleOf(title)],
            [...around, ...(settings.length > 0 ? [settings] : []), ...inner],
          );
        }
        return;
      }
      case "test": {
        const { title } = found;
        result.push({
          file,
          key: [...path, titleOf(title)].join(" > "),
          source: syntaxKey([syntaxOf(found), around]),
          line: found.call.loc.start.line,
        });
        return;
      }
      default:
        for (const child of childNodes(node)) {
          visit(child, path, around);
        }
    }
  }
  const rootHooks = hooksOf(program.body);
  for (const statement of program.body) {
    visit(statement, [], rootHooks);
  }
  return result;
}

const sameTest = (test: Registration) =>
  `${test.file}\0${test.key}\0${test.source}`;
const sameSourceInFile = (test: Registration) => `${test.file}\0${test.source}`;
const sameSourceAnywhere = (test: Registration) => test.source;

export function legacyTestReports(files: LegacyTestFile[]) {
  let heads = files.flatMap(({ file, after }) =>
    after === undefined ? [] : registrations(file, after),
  );
  let bases = files.flatMap(({ file, before }) =>
    before === undefined ? [] : registrations(file, before),
  );
  for (const signature of [sameTest, sameSourceInFile, sameSourceAnywhere]) {
    const waiting = Map.groupBy(bases, signature);
    heads = heads.filter(
      (test) => waiting.get(signature(test))?.shift() === undefined,
    );
    bases = [...waiting.values()].flat();
  }
  return heads.map(({ file, key, line }) => ({ file, key, line }));
}
