import { MAX_PREFIX_ROWS } from "~/server/logs/merge-page";

export function seekRoundLimit(offset: number, sources: number) {
  let skip = offset;
  const shortSourceRounds = sources;
  const recountRounds = 2;
  let rounds = shortSourceRounds + recountRounds;
  while (skip > Math.max(MAX_PREFIX_ROWS, sources)) {
    skip -= Math.max(1, Math.floor(skip / sources));
    rounds += 1;
  }
  return rounds;
}
