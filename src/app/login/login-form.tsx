"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Lock } from "lucide-react";
import { useActionState, useEffect } from "react";
import { login } from "~/app/login/actions";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "~/components/ui/input-group";

export function LoginForm() {
  const [state, action, pending] = useActionState(login, undefined);
  const queryClient = useQueryClient();

  // Logging out doesn't reload the page, so the dashboard's data is still cached.
  useEffect(() => queryClient.clear(), [queryClient]);

  return (
    <form action={action} className="flex w-full max-w-sm flex-col gap-2">
      <InputGroup className="h-11 bg-card/40 backdrop-blur-md dark:bg-card/40">
        <InputGroupAddon>
          <Lock />
        </InputGroupAddon>
        <InputGroupInput
          aria-describedby={state ? "login-error" : undefined}
          aria-invalid={state !== undefined}
          aria-label="Password"
          autoComplete="current-password"
          autoFocus
          name="password"
          placeholder="Password"
          required
          type="password"
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            aria-label="Sign in"
            disabled={pending}
            size="icon-sm"
            type="submit"
            variant="default"
          >
            <ArrowRight />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {state ? (
        <p
          className="px-1 text-sm text-destructive"
          id="login-error"
          role="alert"
        >
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
