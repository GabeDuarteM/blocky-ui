export const faults = {
  http: ["secondary", "/api/cache/flush", "http"],
  timeout: ["secondary", "/api/blocking/disable?duration=5m", "timeout"],
  response: ["secondary", "/api/query", "response"],
  shortTimer: ["primary", "/api/blocking/disable?duration=5m", "shorten"],
  holdCache: ["primary", "/api/cache/flush", "hold"],
  holdBlocking: ["secondary", "/api/blocking/disable?duration=0", "hold"],
  holdQuery: ["primary", "/api/query", "hold"],
} as const;

export type Fault = keyof typeof faults;

export function nextFault(rule: (typeof faults)[Fault]) {
  const [target, request, action] = rule;
  let pending = true;
  return (server: string, path: string) => {
    if (pending && server === target && path === request) {
      pending = false;
      return action;
    }
  };
}
