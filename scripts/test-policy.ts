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

function statements(filePath: string, text: string) {
  const { body, tokens } = parse(text, { filePath, sourceType: "module" });

  function callOf(statement: (typeof body)[number]) {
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
        removable: name === "it" || name === "test" || name === "describe",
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
  return firstEdit(statements(file, before), statements(file, after));
}
