"use client";

import { themeScript } from "~/lib/theme";

// React warns when a client render produces a <script>, which it never runs
// anyway. Marking the browser copy as text/plain keeps the server copy working,
// and only a client component renders in both places, so keep "use client".
export function ThemeScript() {
  return (
    <script
      // biome-ignore lint/security/noDangerouslySetInnerHtml: A static script built from our own code, with no user input.
      dangerouslySetInnerHTML={{ __html: themeScript }}
      suppressHydrationWarning
      type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
    />
  );
}
