import { parse } from "@typescript-eslint/parser";

interface Statement {
  line: number;
  key: string;
  removable: boolean;
  children?: Statement[];
}

function syntaxKey(statement: object, suiteBody?: object) {
  return JSON.stringify(statement, (key, value: unknown) => {
    if (
      key === "loc" ||
      key === "range" ||
      value === suiteBody ||
      typeof value === "bigint"
    ) {
      return;
    }
    return value;
  });
}

type Program = ReturnType<typeof parse>;
type ProgramStatement = Program["body"][number];

// The names a declaration binds, when it runs no code as the file loads.
function inertNames(statement: ProgramStatement) {
  switch (statement.type) {
    case "FunctionDeclaration":
      return statement.id ? [statement.id.name] : undefined;
    case "TSTypeAliasDeclaration":
    case "TSInterfaceDeclaration":
      return [statement.id.name];
    case "VariableDeclaration": {
      if (statement.kind === "using" || statement.kind === "await using") {
        return;
      }
      const names: string[] = [];
      for (const { id, init } of statement.declarations) {
        const inert =
          init === null ||
          init.type === "Literal" ||
          init.type === "ArrowFunctionExpression" ||
          init.type === "FunctionExpression" ||
          (init.type === "TemplateLiteral" && init.expressions.length === 0);
        if (id.type !== "Identifier" || !inert) {
          return;
        }
        names.push(id.name);
      }
      return names;
    }
    default:
      return;
  }
}

function statements(
  { body, tokens }: Program,
  text: string,
  referenced: ReadonlySet<string>,
) {
  function callOf(statement: ProgramStatement) {
    if (
      statement.type === "ExpressionStatement" &&
      statement.expression.type === "CallExpression"
    ) {
      return statement.expression;
    }
  }

  function collect(nodes: typeof body): Statement[] {
    const result: Statement[] = [];
    for (const statement of nodes) {
      const { line } = statement.loc.start;
      if (
        statement.type === "ImportDeclaration" &&
        statement.specifiers.length > 0
      ) {
        for (const specifier of statement.specifiers) {
          result.push({
            line,
            key: JSON.stringify([
              statement.importKind,
              statement.source.value,
              text.slice(...specifier.range),
            ]),
            removable: true,
          });
        }
        continue;
      }

      const call = callOf(statement);
      const name =
        call &&
        tokens.find((token) => token.range[0] === statement.range[0])?.value;
      const callback = call?.arguments[1];
      if (
        name === "describe" &&
        (callback?.type === "ArrowFunctionExpression" ||
          callback?.type === "FunctionExpression") &&
        callback.body.type === "BlockStatement"
      ) {
        const block = callback.body;
        result.push({
          line,
          key: syntaxKey(statement, block),
          children: collect(block.body),
          removable: true,
        });
        continue;
      }
      result.push({
        line,
        key: syntaxKey(statement),
        removable:
          name === "it" ||
          name === "test" ||
          name === "describe" ||
          (inertNames(statement)?.every((bound) => !referenced.has(bound)) ??
            false),
      });
    }
    return result;
  }

  return collect(body);
}

function firstEdit(
  before: Statement[],
  after: Statement[],
): number | undefined {
  let index = 0;
  for (const prior of before) {
    const next = after[index];
    if (
      prior.key === next?.key &&
      firstEdit(prior.children ?? [], next.children ?? []) === undefined
    ) {
      index += 1;
    } else if (!prior.removable) {
      return next?.line ?? prior.line;
    }
  }
  return after[index]?.line;
}

export function legacyTestEdit(file: string, before: string, after: string) {
  const prior = parse(before, { filePath: file, sourceType: "module" });
  const next = parse(after, { filePath: file, sourceType: "module" });
  const referenced = new Set(
    next.tokens
      .filter(({ type }) => type === "Identifier" || type === "JSXIdentifier")
      .map(({ value }) =>
        value.replace(/\\u(?:\{[0-9a-f]+\}|[0-9a-f]{4})/giu, (sequence) =>
          String.fromCodePoint(
            Number.parseInt(sequence.replace(/[\\u{}]/gu, ""), 16),
          ),
        ),
      ),
  );
  return firstEdit(
    statements(prior, before, referenced),
    statements(next, after, referenced),
  );
}
