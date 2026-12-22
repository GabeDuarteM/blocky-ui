import { cookies } from "next/headers";
import { unixSeconds, verifySession } from "~/server/auth/session";
import { getConfiguration } from "~/server/config";

export const SESSION_COOKIE = "blocky-ui-session";

export async function isAuthenticated() {
  const { auth } = await getConfiguration();
  if (!auth) {
    return true;
  }
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token !== undefined && verifySession(token, auth, unixSeconds());
}
