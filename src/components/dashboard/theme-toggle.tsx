"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";
import { Button } from "~/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import type { ThemePreference } from "~/lib/theme";
import {
  isThemePreference,
  readThemePreference,
  setThemePreference,
  subscribeToTheme,
  themePreferences,
} from "~/lib/theme";

const themes = {
  light: { label: "Light", Icon: Sun },
  dark: { label: "Dark", Icon: Moon },
  system: { label: "System", Icon: Monitor },
} satisfies Record<ThemePreference, unknown>;

function handleThemeChange(value: string) {
  if (isThemePreference(value)) {
    setThemePreference(value);
  }
}

export function ThemeToggle() {
  const preference = useSyncExternalStore(
    subscribeToTheme,
    readThemePreference,
    () => "system" as const,
  );
  const { Icon } = themes[preference];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label="Theme" size="icon" variant="outline">
          <Icon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={preference}
          onValueChange={handleThemeChange}
        >
          {themePreferences.map((theme) => {
            const { label, Icon: ItemIcon } = themes[theme];
            return (
              <DropdownMenuRadioItem key={theme} value={theme}>
                <ItemIcon />
                {label}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
