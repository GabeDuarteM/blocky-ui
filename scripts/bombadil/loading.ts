export const timingBudgetMs = 1000;

interface LoadingWait {
  id: number;
  region: string;
  start: number;
  ms: number;
  unfinished: boolean;
}

export function createLoadingTracker<Key>(budgetMs: number) {
  type Episode = Pick<LoadingWait, "id" | "region" | "start">;
  const active = new Map<Key, Episode>();
  const waits: LoadingWait[] = [];
  let id = 0;

  function record(episode: Episode, now: number, unfinished: boolean) {
    const ms = now - episode.start;
    if (ms >= budgetMs) {
      waits.push({ ...episode, ms, unfinished });
    }
  }

  return {
    observe(now: number, visible: ReadonlyMap<Key, string>) {
      for (const [key, episode] of active) {
        if (!visible.has(key)) {
          record(episode, now, false);
          active.delete(key);
        }
      }
      for (const [key, region] of visible) {
        const episode = active.get(key);
        if (episode) {
          episode.region = region;
        } else {
          id += 1;
          active.set(key, { id, region, start: now });
        }
      }
    },
    read(now: number) {
      for (const episode of active.values()) {
        record(episode, now, true);
      }
      return waits.splice(0);
    },
  };
}
