import { cookies } from "next/headers";
import {
  knownBrowserToken,
  secretsMatch,
  unixSeconds,
  verifySession,
} from "~/server/auth/session";
import { getConfiguration } from "~/server/config";
import type { AdminAuth } from "~/server/config/schema";

export const SESSION_COOKIE = "blocky-ui-session";
export const KNOWN_BROWSER_COOKIE = "blocky-ui-known-browser";
// The longest lifetime Chrome accepts.
export const KNOWN_BROWSER_MAX_AGE = 400 * 24 * 60 * 60;

export async function isAuthenticated() {
  const { auth } = await getConfiguration();
  if (!auth) {
    return true;
  }
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token !== undefined && verifySession(token, auth, unixSeconds());
}

export async function currentBrowser(auth: AdminAuth) {
  const token = (await cookies()).get(KNOWN_BROWSER_COOKIE)?.value ?? "";
  return secretsMatch(token, knownBrowserToken(auth)) ? "known" : "unknown";
}
