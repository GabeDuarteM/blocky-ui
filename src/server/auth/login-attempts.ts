const FREE_ATTEMPTS = 10;
const RECOVERY_MS = 30_000;

// Not counted per IP, because Next only gives us the client's IP through
// x-forwarded-for, which the client can fake. Browsers that logged in before
// have their own attempts, so a bot can't lock the owner out.
const allAttemptsBackAt = { known: 0, unknown: 0 };

type Browser = keyof typeof allAttemptsBackAt;

export function loginsBlocked(browser: Browser) {
  return (
    allAttemptsBackAt[browser] - performance.now() >
    (FREE_ATTEMPTS - 1) * RECOVERY_MS
  );
}

export function recordWrongPassword(browser: Browser) {
  allAttemptsBackAt[browser] =
    Math.max(allAttemptsBackAt[browser], performance.now()) + RECOVERY_MS;
}
