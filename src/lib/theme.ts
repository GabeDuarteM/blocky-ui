export const themePreferences = ["light", "dark", "system"] as const;

export type ThemePreference = (typeof themePreferences)[number];

export function isThemePreference(value: unknown): value is ThemePreference {
  return themePreferences.some((theme) => theme === value);
}

const storageKey = "blocky-ui.theme";
const changeEvent = "blocky-ui:theme";

// Serialized into the document head, so this can only use its arguments and browser globals.
function initializeTheme(key: string, event: string) {
  const scheme = matchMedia("(prefers-color-scheme: dark)");

  function apply() {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(key);
    } catch {
      // Storage can be blocked, which falls back to the system theme.
    }
    document.documentElement.classList.toggle(
      "dark",
      stored === "dark" || (stored !== "light" && scheme.matches),
    );
  }

  apply();
  scheme.addEventListener("change", apply);
  window.addEventListener("storage", apply);
  window.addEventListener(event, apply);
}

export const themeScript = `(${initializeTheme.toString()})(${JSON.stringify(storageKey)},${JSON.stringify(changeEvent)})`;

export function readThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(storageKey);
    return isThemePreference(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

export function setThemePreference(theme: ThemePreference) {
  try {
    localStorage.setItem(storageKey, theme);
  } catch {
    return;
  }
  // Browsers only send storage events to the other tabs.
  window.dispatchEvent(new Event(changeEvent));
}

export function subscribeToTheme(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(changeEvent, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(changeEvent, listener);
  };
}
