import { z } from "zod";
export type Observation = z.infer<typeof observation>;

export const observation = z.object({
  id: z.string(),
  state: z.string(),
  event: z.string(),
});

export const scriptReport = z.object({
  observations: z.array(observation),
  scenarios: z.array(
    z.object({
      name: z.string(),
      status: z.enum(["passed", "failed", "skipped"]),
      reason: z.string().optional(),
    }),
  ),
});
export type ScriptReport = z.infer<typeof scriptReport>;

export function controlCoverage(
  registered: readonly string[],
  observations: Observation[],
  required = registered,
) {
  const known = new Set(registered);
  const items = Object.groupBy(observations, (item) => item.id);
  const controls = Array.from(
    new Set([...registered, ...Object.keys(items)]),
    (id) => {
      const history = items[id] ?? [];
      const states = Array.from(
        Map.groupBy(history, (item) => item.state),
        ([state, records]) => {
          const events = new Set(records.map((item) => item.event));
          events.delete("seen");
          return { state, events: [...events] };
        },
      );
      let status = "not reached";
      if (
        states.some((item) => item.state !== "disabled" && item.events.length)
      ) {
        status = "interacted";
      } else if (states.some((item) => item.state !== "disabled")) {
        status = "untouched";
      } else if (states.length) {
        status = "disabled only";
      }
      return { id, status, states, required: required.includes(id) };
    },
  );
  return {
    controls,
    complete: controls.every(
      (control) =>
        known.has(control.id) &&
        (!control.required || control.status === "interacted"),
    ),
    unregistered: Object.keys(items).filter((id) => !known.has(id)),
    untouched: controls
      .filter((item) => item.required && item.status === "untouched")
      .map((item) => item.id),
    notReached: controls
      .filter((item) => item.required && item.status === "not reached")
      .map((item) => item.id),
  };
}
