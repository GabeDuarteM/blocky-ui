import { expect } from "@playwright/test";
import type { Effect } from "./proxy.ts";
import type { Fault } from "./server-fault.ts";

async function control(path: string, body?: string) {
  const url = process.env.BOMBADIL_PROXY;
  if (!url) {
    throw new Error("Missing BOMBADIL_PROXY for Blocky controls");
  }
  const response = await fetch(url + path, {
    method: body === undefined ? "GET" : "POST",
    body,
  });
  if (!response.ok) {
    throw new Error(`Blocky proxy ${path} returned ${response.status}`);
  }
  return response;
}

export function reset(fault?: Fault) {
  return control("/reset", fault ?? "");
}

export async function readProxy(
  path: "/held" | "/effects" | "/primary" | "/secondary",
): Promise<unknown> {
  return (await control(path)).json();
}

export async function whileHeld(
  fault: Extract<Fault, `hold${string}`>,
  trigger: () => Promise<unknown>,
  check: () => Promise<unknown>,
) {
  await reset(fault);
  await trigger();
  await expect.poll(() => readProxy("/held"), { intervals: [16] }).toBe(true);
  try {
    await check();
  } finally {
    await control("/release", "");
  }
}

export async function expectEffects(...expected: Effect[]) {
  const observed = await readProxy("/effects");
  expect(observed).toEqual(expect.arrayContaining(expected));
  expect(observed).toHaveLength(expected.length);
}
