import { parse } from "@typescript-eslint/parser";

interface Statement {
  line: number;
  key: string;
  removable: boolean;
  children?: Statement[];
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

      const [start, end] = statement.range;
      const words = tokens.filter(
        (token) => token.range[0] >= start && token.range[1] <= end,
      );
      const call = callOf(statement);
      const name = call && words[0]?.value;
      const callback = call?.arguments[1];
      if (
        name === "describe" &&
        (callback?.type === "ArrowFunctionExpression" ||
          callback?.type === "FunctionExpression") &&
        callback.body.type === "BlockStatement"
      ) {
        const block = callback.body;
        const header = words.filter(
          (token) =>
            token.range[0] < block.range[0] || token.range[0] >= block.range[1],
        );
        result.push({
          line,
          key: JSON.stringify(header.map((token) => token.value)),
          children: collect(block.body),
          removable: true,
        });
        continue;
      }
      result.push({
        line,
        key: JSON.stringify(words.map((token) => token.value)),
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
