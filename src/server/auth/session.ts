import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { AdminAuth } from "~/server/config/schema";

export const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

function signed({ password, secret }: AdminAuth, value: string) {
  const key = createHmac("sha256", secret).update(password).digest();
  const signature = createHmac("sha256", key).update(value).digest("base64url");
  return `${value}.${signature}`;
}

export function unixSeconds() {
  return Math.floor(Date.now() / 1000);
}

export function secretsMatch(actual: string, expected: string) {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}

export function mintSession(auth: AdminAuth, now: number) {
  return signed(auth, String(now + SESSION_MAX_AGE));
}

export function verifySession(token: string, auth: AdminAuth, now: number) {
  const [expiry = ""] = token.split(".", 1);
  return secretsMatch(token, signed(auth, expiry)) && now < Number(expiry);
}

export function knownBrowserToken(auth: AdminAuth) {
  return signed(auth, "known-browser");
}
