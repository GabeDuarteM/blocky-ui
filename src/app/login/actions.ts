"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE } from "~/server/auth";
import {
  loginsBlocked,
  recordWrongPassword,
} from "~/server/auth/login-attempts";
import {
  mintSession,
  passwordMatches,
  SESSION_MAX_AGE,
  unixSeconds,
} from "~/server/auth/session";
import { getConfiguration } from "~/server/config";

export type LoginState = { error: string } | undefined;

// Plain-HTTP LAN installs must still be able to log in, so the cookie is only
// marked Secure when the browser reached us over HTTPS. Next fills in
// x-forwarded-proto from the socket when no proxy set it.
async function cookieOptions() {
  const [proto = ""] = ((await headers()).get("x-forwarded-proto") ?? "").split(
    ",",
  );
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: proto.trim() === "https",
  } as const;
}

export async function login(
  _previous: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const { auth } = await getConfiguration();
  if (!auth) {
    redirect("/");
  }
  if (loginsBlocked()) {
    return { error: "Too many attempts. Try again later." };
  }
  const candidate = formData.get("password");
  if (
    typeof candidate !== "string" ||
    !passwordMatches(candidate, auth.password)
  ) {
    recordWrongPassword();
    return { error: "Wrong password" };
  }
  (await cookies()).set(SESSION_COOKIE, mintSession(auth, unixSeconds()), {
    ...(await cookieOptions()),
    maxAge: SESSION_MAX_AGE,
  });
  redirect("/");
}

export async function logout() {
  (await cookies()).delete({
    name: SESSION_COOKIE,
    ...(await cookieOptions()),
  });
  redirect("/login");
}
