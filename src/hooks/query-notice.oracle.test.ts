import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import { createQueryNotice } from "./query-notice";

interface Notification {
  id?: number | string;
  description: string;
  action: { label: string; onClick: () => void };
}

const toast = vi.hoisted(() => ({ error: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const history = fc.array(fc.boolean(), { minLength: 1, maxLength: 10 });
oracleProperty({
  id: "latest-query-notification",
  owns: ["src/hooks/query-notice.ts#createQueryNotice"],
  law: {
    statement:
      "The latest failed query offers Retry exactly once. A new submission retires an old Retry immediately, even while its notification is closing. Unrelated notices stay visible.",
    authority:
      "Dashboard query tool and Sonner notification dismissal by ID after an exit animation.",
    limits:
      "Completed submissions, true for failures. The old notification finishes closing after the next result arrives.",
  },
  histories: {
    arbitrary: history,
    fixedSeeds: [1],
    runs: 20,
    bases: 2,
    fixed: [
      { name: "second failure before the first closes", history: [true, true] },
      { name: "correction during dismissal", history: [true, false] },
    ],
    states: ["overlap"],
    constructed: [
      {
        name: "two failed requests",
        enters: ["overlap"],
        build: (items) => [true, true, ...items.slice(2)],
      },
    ],
  },
  reached: (items) =>
    items.some((failed, i) => failed && items[i - 1]) ? ["overlap"] : [],
  model: (items) => [
    ...items.map((failed, i) =>
      failed ? ["unrelated", `Failed: host${i}.test Retry`] : ["unrelated"],
    ),
    items.at(-1) ? [items.length - 1] : [],
  ],
  driver: (items, observe) => {
    const visible = new Map<number | string, string>([["other", "unrelated"]]);
    let closing: number | string | undefined;
    const actions: (() => void)[] = [];
    const retries: number[] = [];
    toast.dismiss.mockImplementation((id?: number | string) => {
      if (id === undefined) {
        visible.clear();
      }
      closing = id;
    });
    toast.error.mockImplementation((title: string, notice: Notification) => {
      const id = notice.id ?? actions.length;
      visible.set(id, `${title}: ${notice.description} ${notice.action.label}`);
      actions.push(notice.action.onClick);
      return id;
    });
    try {
      const notifications = createQueryNotice();
      for (const [index, failed] of items.entries()) {
        notifications.dismiss();
        if (failed) {
          notifications.show("Failed", `host${index}.test`, () =>
            retries.push(index),
          );
        }
        if (closing !== undefined) {
          visible.delete(closing);
          closing = undefined;
        }
        observe("visible", [...visible.values()]);
      }
      for (const retry of actions) {
        retry();
        retry();
      }
      observe("retried", retries);
    } catch (error) {
      observe("error", String(error));
    }
  },
  check: (_, trace, expected) =>
    differs(
      "notifications",
      "latest-query-notification",
      trace.map((step) => step.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "latest error vanished",
      law: "latest-query-notification",
      history: { fixed: "second failure before the first closes" },
      corrupt: (trace) =>
        trace.map((step, i) =>
          i === 1 ? { ...step, value: ["unrelated"] } : step,
        ),
    },
  ],
});
