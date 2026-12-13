import { createHash } from "node:crypto";

export function digest(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex")
    .slice(0, 24);
}

export interface Mutation {
  key: string;
  source: string;
  function: string;
  operator: string;
  outcome: string;
  class?: string;
  detail?: string;
  oracleFiles: string[];
}

export function identify(mutation: Mutation) {
  return `${mutation.source}#${mutation.function}:${mutation.operator}:${digest(mutation.key)}`;
}

type FileHash = (path: string) => string;

export function coverage(results: Mutation[], fileHash: FileHash) {
  const owners = new Set(results.flatMap((result) => result.oracleFiles));
  return {
    caught: results
      .filter((m) => m.outcome === "killed")
      .map(identify)
      .sort(),
    oracles: Object.fromEntries(
      [...owners].sort().map((file) => [file, fileHash(file)]),
    ),
  };
}

function fingerprint(mutation: Mutation, fileHash: FileHash) {
  return digest([
    mutation.outcome,
    mutation.class,
    mutation.detail,
    fileHash(mutation.source),
    mutation.oracleFiles.toSorted(),
  ]);
}

interface Baseline {
  reviews: ReadonlyMap<string, string>;
  caught: string[];
  oracles: Record<string, string>;
}

export function compareReviews(
  { reviews, caught, oracles }: Baseline,
  results: Mutation[],
  fileHash: FileHash,
  partial: boolean,
) {
  const known = new Set([...reviews.keys(), ...caught]);
  const outcomes = new Map<string, string>();
  const reviewed: Mutation[] = [];
  const regressed: string[] = [];
  const newlyCaught: string[] = [];
  const added: Record<string, string> = {};
  const changed: Record<string, string> = {};

  for (const result of results) {
    const key = identify(result);
    outcomes.set(key, result.outcome);
    if (result.outcome === "killed") {
      if (!(known.has(key) || partial)) {
        newlyCaught.push(key);
      }
      continue;
    }
    if (result.outcome === "unowned") {
      continue;
    }
    const previous = reviews.get(key);
    if (known.has(key) && previous === undefined) {
      regressed.push(key);
      continue;
    }
    const current = fingerprint(result, fileHash);
    if (previous === undefined) {
      added[key] = current;
    } else if (current === previous) {
      reviewed.push(result);
    } else {
      changed[key] = current;
    }
  }

  const owners = new Set(reviewed.flatMap((result) => result.oracleFiles));
  return {
    added,
    changed,
    changedOracles: [...owners].filter(
      (file) => oracles[file] !== fileHash(file),
    ),
    newlyCaught,
    regressed,
    reviewed: reviewed.map(identify),
    resolved: [...reviews.keys()].filter(
      (key) => outcomes.get(key) === "killed",
    ),
    lostOwnership: [...known].filter((key) => outcomes.get(key) === "unowned"),
    missing: partial ? [] : [...known].filter((key) => !outcomes.has(key)),
  };
}
