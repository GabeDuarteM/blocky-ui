import { existsSync, writeFileSync } from "node:fs";
import type { logSamples } from "./log-samples.ts";
import { combinations, filterCase, modes } from "./matrix.ts";
import type { Reference } from "./walk-model.ts";
import { depth } from "./walk-model.ts";

export function walkReference(lookup: ReturnType<typeof logSamples>) {
  const limit = depth * 10;
  const reference: Reference = {};
  for (const mode of modes) {
    for (const { reason, type } of combinations) {
      const group = lookup(mode, reason, type);
      const rows = group
        .page(0, Math.min(limit, group.count))
        .map((row) => [row.domain, row.client, row.type, row.reason]);
      reference[filterCase(mode, reason, type)] = { count: group.count, rows };
    }
  }
  return reference;
}

export function writeWalk(
  lookup: ReturnType<typeof logSamples>,
  output: string,
) {
  if (existsSync(output)) {
    return;
  }
  const reference = walkReference(lookup);
  writeFileSync(
    output,
    `import {configure} from "../../../scripts/bombadil/walk.ts";\nconfigure(${JSON.stringify(reference)});\nexport {explore,correctHistory,historyAvailable,noDashboardErrors} from "../../../scripts/bombadil/walk.ts"; export * from "@antithesishq/bombadil/browser/defaults/properties";\n`,
  );
}
