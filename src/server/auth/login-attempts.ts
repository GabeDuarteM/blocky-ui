const FREE_ATTEMPTS = 10;
const RECOVERY_MS = 30_000;

// Shared by all visitors because Next only gives us the client's IP through
// x-forwarded-for, which the client can fake.
let allAttemptsBackAt = 0;

export function loginsBlocked() {
  return (
    allAttemptsBackAt - performance.now() > (FREE_ATTEMPTS - 1) * RECOVERY_MS
  );
}

export function recordWrongPassword() {
  allAttemptsBackAt =
    Math.max(allAttemptsBackAt, performance.now()) + RECOVERY_MS;
}
