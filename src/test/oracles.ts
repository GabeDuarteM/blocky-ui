import type { Observation } from "@tanstack/oracles";
import type fc from "fast-check";

export type ArbitraryValue<T> = T extends fc.Arbitrary<infer V> ? V : never;

export type Observe = (checkpoint: string, value: unknown) => void;

export function recordErrors<Plan>(
  driver: (plan: Plan, observe: Observe) => Promise<void>,
) {
  return async (plan: Plan, observe: Observe) => {
    try {
      await driver(plan, observe);
    } catch (error) {
      observe("error", String(error));
    }
  };
}

export const observed = (
  observations: readonly Observation[],
  checkpoint: string,
) => observations.find((o) => o.checkpoint === checkpoint)?.value;
