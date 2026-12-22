import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { redirectOnUnauthorized } from "./redirect-on-unauthorized";

const LAW = "unauthorized-redirect";
const status = fc.oneof(
  fc.constant(401),
  fc.constantFrom(200, 207, 400, 403, 404, 500, 502),
  fc.integer({ min: 100, max: 599 }),
);

oracleProperty({
  id: LAW,
  owns: ["src/trpc/redirect-on-unauthorized.ts#redirectOnUnauthorized"],
  law: {
    statement:
      "Every tRPC response with status 401 sends the browser to /login exactly once. Responses with any other status cause no navigation. Either way the request reaches fetch unchanged and the caller gets the same response back.",
    authority:
      "Admin password design by Gabe Duarte (@GabeDuarteM), 2026-12-21: once the session is gone (logout elsewhere, expiry or a secret change), the open dashboard goes to the login page instead of showing every server as offline. The API answers those requests with 401 (RFC 9110, section 15.5.2).",
    limits:
      "Status codes 100 to 599 with stand-in responses, one request at a time. The browser navigation is a recorded callback, and the live redirect is checked in the browser.",
  },
  histories: {
    arbitrary: fc.array(status, { minLength: 1, maxLength: 12 }),
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    fixed: [
      { name: "session ends between polls", history: [200, 200, 401] },
      { name: "forbidden is not a login", history: [403] },
      { name: "every poll rejected", history: [401, 401, 401] },
    ],
    states: ["unauthorized", "authorized"],
    constructed: [
      {
        name: "401 after other responses",
        enters: ["unauthorized", "authorized"],
        build: (statuses) => [...statuses.filter((s) => s !== 401), 200, 401],
      },
    ],
  },
  reached: (statuses) => [
    ...(statuses.includes(401) ? ["unauthorized"] : []),
    ...(statuses.some((s) => s !== 401) ? ["authorized"] : []),
  ],
  model: (statuses) =>
    statuses.map((s, index) => ({
      request: `/api/trpc/${index}`,
      navigations: s === 401 ? ["/login"] : [],
      sameResponse: true,
    })),
  driver: async (statuses, observe) => {
    const responses = statuses.map((s) => ({ status: s }));
    const queue = [...responses];
    const requests: string[] = [];
    const navigations: string[] = [];
    const wrapped = redirectOnUnauthorized(
      (input: string) => {
        requests.push(input);
        return Promise.resolve(queue.shift() ?? { status: 0 });
      },
      (path) => navigations.push(path),
    );
    for (const [index, response] of responses.entries()) {
      try {
        // biome-ignore lint/performance/noAwaitInLoops: The dashboard's requests go through one wrapper, and each step reads only the navigations its own response caused.
        const returned = await wrapped(`/api/trpc/${index}`);
        observe(`${index}:fetch`, {
          request: requests.splice(0).join(","),
          navigations: navigations.splice(0),
          sameResponse: returned === response,
        });
      } catch (error) {
        observe(`${index}:fetch`, { error: String(error) });
        return;
      }
    }
  },
  check: (_, trace, expected) => {
    for (const [index, value] of expected.entries()) {
      const mismatch = differs(
        `${index}:fetch`,
        LAW,
        trace[index]?.value,
        value,
      );
      if (mismatch) {
        return mismatch;
      }
    }
    return differs("end", LAW, trace.length, expected.length) ?? pass;
  },
  calibrations: [
    {
      name: "a 401 does not redirect",
      law: LAW,
      history: { fixed: "session ends between polls" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "2:fetch"
            ? {
                ...item,
                value: {
                  request: "/api/trpc/2",
                  navigations: [],
                  sameResponse: true,
                },
              }
            : item,
        ),
    },
    {
      name: "a 403 redirects",
      law: LAW,
      history: { fixed: "forbidden is not a login" },
      corrupt: (trace) =>
        trace.map((item) => ({
          ...item,
          value: {
            request: "/api/trpc/0",
            navigations: ["/login"],
            sameResponse: true,
          },
        })),
    },
  ],
});
