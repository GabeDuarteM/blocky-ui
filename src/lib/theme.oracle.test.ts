import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import {
  readThemePreference,
  setThemePreference,
  subscribeToTheme,
  themeScript,
} from "./theme";

const choices = ["light", "dark", "system"] as const;
const theme = fc.constantFrom(...choices);
const storageKey = "blocky-ui.theme";
const operation = fc.oneof(
  fc.record({ kind: fc.constant("pick"), theme }),
  fc.record({ kind: fc.constant("remote"), theme }),
  fc.record({ kind: fc.constant("os"), dark: fc.boolean() }),
  fc.record({ kind: fc.constant("reload") }),
);
const freshOnDarkOs = "first visit on a dark OS";
const lightSurvivesReload = "Light picked on a dark OS survives a reload";
const remoteDark =
  "Dark picked in another tab stays selected across OS changes";

function initialChoice(stored: string | null) {
  return choices.find((choice) => choice === stored) ?? "system";
}

oracleProperty({
  id: "theme-preference",
  owns: [
    "src/lib/theme.ts#themeScript",
    "src/lib/theme.ts#readThemePreference",
    "src/lib/theme.ts#setThemePreference",
    "src/lib/theme.ts#subscribeToTheme",
  ],
  law: {
    statement:
      "The page is dark exactly when the saved choice is Dark, or when it is System and the OS prefers dark. A missing or unknown saved value means System. A pick in any tab updates every open page and mounted toggle, survives reloads and leaves other apps' preferences alone. Unmounted toggles stop receiving updates. Without usable storage the page follows the OS, shows System and ignores picks.",
    authority:
      "The theme request (https://github.com/GabeDuarteM/blocky-ui/issues/591) and the two-tab regression. System is the agreed default.",
    limits:
      "Models one tab receiving storage events. Playwright checks real tabs and the menu.",
  },
  histories: {
    arbitrary: fc.record({
      osDark: fc.boolean(),
      blocked: fc.boolean(),
      stored: fc.option(fc.oneof(theme, fc.string()), { nil: null }),
      steps: fc.array(operation, { maxLength: 8 }),
    }),
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    states: [
      "choice overrides OS",
      "system follows OS",
      "unknown saved value",
      "storage blocked",
      "another tab picks a theme",
    ],
    fixed: [
      {
        name: remoteDark,
        history: {
          osDark: false,
          blocked: false,
          stored: null,
          steps: [
            { kind: "remote", theme: "dark" },
            { kind: "os", dark: true },
            { kind: "os", dark: false },
          ],
        },
        enters: ["another tab picks a theme", "choice overrides OS"],
      },
      {
        name: freshOnDarkOs,
        history: {
          osDark: true,
          blocked: false,
          stored: null,
          steps: [{ kind: "os", dark: false }],
        },
        enters: ["system follows OS"],
      },
      {
        name: lightSurvivesReload,
        history: {
          osDark: true,
          blocked: false,
          stored: null,
          steps: [{ kind: "pick", theme: "light" }, { kind: "reload" }],
        },
        enters: ["choice overrides OS"],
      },
    ],
    constructed: [
      {
        name: "another tab overrides the OS",
        enters: ["another tab picks a theme"],
        build: (history) => ({
          ...history,
          blocked: false,
          stored: "system",
          steps: [
            { kind: "remote", theme: history.osDark ? "light" : "dark" },
            ...history.steps.slice(0, 7),
          ],
        }),
      },
      {
        name: "choice against the OS",
        enters: ["choice overrides OS"],
        build: (history) => ({
          ...history,
          blocked: false,
          steps: [
            { kind: "pick", theme: history.osDark ? "light" : "dark" },
            ...history.steps.slice(0, 7),
          ],
        }),
      },
      {
        name: "OS flips while on System",
        enters: ["system follows OS"],
        build: (history) => ({
          ...history,
          blocked: false,
          steps: [
            { kind: "pick", theme: "system" },
            { kind: "os", dark: !history.osDark },
            ...history.steps.slice(0, 6),
          ],
        }),
      },
      {
        name: "value left by something else",
        enters: ["unknown saved value"],
        build: (history) => ({ ...history, blocked: false, stored: "sepia" }),
      },
      {
        name: "storage blocked by the browser",
        enters: ["storage blocked"],
        build: (history) => ({
          ...history,
          blocked: true,
          stored: "dark",
          steps: [
            { kind: "pick", theme: history.osDark ? "light" : "dark" },
            ...history.steps.slice(0, 7),
          ],
        }),
      },
    ],
  },
  reached: ({ osDark, blocked, stored, steps }) => {
    if (blocked) {
      return ["storage blocked"];
    }
    const states: string[] = [];
    let choice = initialChoice(stored);
    if (stored !== null && choice !== stored) {
      states.push("unknown saved value");
    }
    let os = osDark;
    for (const s of steps) {
      if (s.kind === "remote") {
        states.push("another tab picks a theme");
      }
      if (s.kind === "pick" || s.kind === "remote") {
        choice = s.theme;
      }
      if (s.kind === "os") {
        if (s.dark !== os && choice === "system") {
          states.push("system follows OS");
        }
        os = s.dark;
      }
      if ((choice === "light" && os) || (choice === "dark" && !os)) {
        states.push("choice overrides OS");
      }
    }
    return states;
  },
  model: ({ osDark, blocked, stored, steps }) => {
    let os = osDark;
    let choice = initialChoice(blocked ? null : stored);
    const expected = (step: string) => ({
      step,
      dark: choice === "dark" || (choice === "system" && os),
      shown: choice,
    });
    return [
      expected("load"),
      ...steps.map((s, index) => {
        if ((s.kind === "pick" || s.kind === "remote") && !blocked) {
          choice = s.theme;
        }
        if (s.kind === "os") {
          os = s.dark;
        }
        return expected(`${index}:${s.kind}`);
      }),
    ];
  },
  driver: ({ osDark, blocked, stored, steps }, observe) => {
    const storage = new Map([["theme", "light"]]);
    const classes = new Set<string>();
    const mediaListeners = new Set<() => void>();
    let os = osDark;
    const usable = () => {
      if (blocked) {
        throw new DOMException("The operation is insecure.", "SecurityError");
      }
    };
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => {
        usable();
        return storage.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        usable();
        storage.set(key, value);
      },
    });
    vi.stubGlobal("matchMedia", (query: string) => {
      const live = query === "(prefers-color-scheme: dark)";
      return {
        get matches() {
          return live && os;
        },
        addEventListener: (_: string, listener: () => void) => {
          if (live) {
            mediaListeners.add(listener);
          }
        },
      };
    });
    vi.stubGlobal("document", {
      documentElement: {
        classList: {
          toggle: (name: string, force: boolean) =>
            force ? classes.add(name) : classes.delete(name),
        },
      },
    });
    if (stored !== null) {
      storage.set(storageKey, stored);
    }

    let shown = "";
    let updatedAfterUnmount = false;
    let unsubscribe: (() => void) | undefined;
    const load = (step: string) => {
      unsubscribe?.();
      vi.stubGlobal("window", new EventTarget());
      classes.clear();
      mediaListeners.clear();
      new Function(themeScript)();
      const unmount = subscribeToTheme(() => {
        updatedAfterUnmount = true;
      });
      unmount();
      shown = readThemePreference();
      unsubscribe = subscribeToTheme(() => {
        shown = readThemePreference();
      });
      observe(step, { step, dark: classes.has("dark"), shown });
    };

    try {
      load("load");
      for (const [index, s] of steps.entries()) {
        const name = `${index}:${s.kind}`;
        if (s.kind === "reload") {
          load(name);
          continue;
        }
        if (s.kind === "pick") {
          setThemePreference(s.theme);
        } else if (s.kind === "remote") {
          if (!blocked) {
            storage.set(storageKey, s.theme);
            window.dispatchEvent(new Event("storage"));
          }
        } else {
          os = s.dark;
          for (const listener of mediaListeners) {
            listener();
          }
        }
        if (storage.get("theme") !== "light") {
          observe(name, "overwrote an unrelated preference");
          return;
        }
        if (updatedAfterUnmount) {
          observe(name, "updated a toggle after it unmounted");
          return;
        }
        observe(name, { step: name, dark: classes.has("dark"), shown });
      }
    } catch (error) {
      observe("error", String(error));
    } finally {
      unsubscribe?.();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) => {
    for (const [index, value] of expected.entries()) {
      const mismatch = differs(
        value.step,
        "theme-preference",
        trace[index]?.value,
        value,
      );
      if (mismatch) {
        return mismatch;
      }
    }
    return pass;
  },
  calibrations: [
    {
      name: "the page follows the other tab but the menu stays on System",
      law: "theme-preference",
      history: { fixed: remoteDark },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "0:remote"
            ? {
                ...item,
                value: { step: "0:remote", dark: true, shown: "system" },
              }
            : item,
        ),
    },
    {
      name: "first visit ignores a dark OS",
      law: "theme-preference",
      history: { fixed: freshOnDarkOs },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "load"
            ? {
                ...item,
                value: { step: "load", dark: false, shown: "system" },
              }
            : item,
        ),
    },
    {
      name: "reload forgets the pick",
      law: "theme-preference",
      history: { fixed: lightSurvivesReload },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "1:reload"
            ? {
                ...item,
                value: { step: "1:reload", dark: true, shown: "system" },
              }
            : item,
        ),
    },
  ],
});
