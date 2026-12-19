"use client";

import { themeScript } from "~/lib/theme";

// React warns when a client render produces a <script>, which it never runs
// anyway. Marking the browser copy as text/plain keeps the server copy working,
// and only a client component renders in both places, so keep "use client".
export function ThemeScript() {
  return (
    <script
      suppressHydrationWarning
      type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
    >
      {themeScript}
    </script>
  );
}
