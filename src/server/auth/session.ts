import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { AdminAuth } from "~/server/config/schema";

export const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

function signed({ password, secret }: AdminAuth, expiry: string) {
  const key = createHmac("sha256", secret).update(password).digest();
  const signature = createHmac("sha256", key)
    .update(expiry)
    .digest("base64url");
  return `${expiry}.${signature}`;
}

export function unixSeconds() {
  return Math.floor(Date.now() / 1000);
}

export function mintSession(auth: AdminAuth, now: number) {
  return signed(auth, String(now + SESSION_MAX_AGE));
}

export function verifySession(token: string, auth: AdminAuth, now: number) {
  const [expiry = ""] = token.split(".", 1);
  const expected = Buffer.from(signed(auth, expiry));
  const actual = Buffer.from(token);
  return (
    actual.length === expected.length &&
    timingSafeEqual(actual, expected) &&
    now < Number(expiry)
  );
}

export function passwordMatches(candidate: string, password: string) {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(candidate), digest(password));
}
