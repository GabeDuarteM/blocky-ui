const unavailable = "Unable to reach the Blocky API.";
export const queryFailure = `Query failed${unavailable}Retry`;
export const commandFailure = `Unable to complete the action${unavailable}`;

export function demoOutage(
  offline: boolean,
  notices: readonly string[],
  log: string,
) {
  if (!offline) {
    return false;
  }
  return (
    log.includes("%cservers.blockingStatus%c") ||
    (notices.includes(queryFailure) && log.includes("%cservers.query%c")) ||
    (notices.includes(commandFailure) && log.includes("%cservers.command%c"))
  );
}
