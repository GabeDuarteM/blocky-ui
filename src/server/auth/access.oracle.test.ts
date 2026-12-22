import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { oracleProperty } from "@tanstack/oracles";
import fc from "fast-check";
import { NextRequest } from "next/server";
import { vi } from "vitest";
import type { AdminAuth } from "~/server/config/schema";
import type { ExpectedObservation } from "~/test/oracles";
import { checkObservations } from "~/test/oracles";

interface CookieWrite {
  name: string;
  value: string;
  deleted: boolean;
  options: Record<string, unknown>;
}
const request = vi.hoisted(() => {
  class Redirected extends Error {
    readonly url: string;
    constructor(url: string) {
      super(`Redirected to ${url}`);
      this.url = url;
    }
  }
  const state: {
    jar: Map<string, string>;
    proto: string | null;
    writes: CookieWrite[];
  } = { jar: new Map(), proto: null, writes: [] };
  return { state, Redirected };
});

vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = request.state.jar.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string, options: Record<string, unknown>) => {
        request.state.writes.push({ name, value, deleted: false, options });
      },
      delete: ({ name, ...options }: { name: string }) => {
        request.state.writes.push({ name, value: "", deleted: true, options });
      },
    }),
  headers: () =>
    Promise.resolve(
      new Headers(
        request.state.proto === null
          ? {}
          : { "x-forwarded-proto": request.state.proto },
      ),
    ),
}));
vi.mock("next/font/google", () => ({
  Geist: () => ({ variable: "" }),
  Jersey_15: () => ({ variable: "" }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new request.Redirected(url);
  },
}));

const COOKIE = "blocky-ui-session";
const KNOWN_COOKIE = "blocky-ui-known-browser";
const THIRTY_DAYS = 30 * 24 * 60 * 60;
const KNOWN_FOR = 400 * 24 * 60 * 60;
const FREE_ATTEMPTS = 10;
const RECOVERY = 30;
const START = 1_800_000_000;
const WRONG = "not the password";
const FOREIGN: AdminAuth = {
  password: "another install's password",
  secret: "another install's secret, long enough",
};
const TOKEN_CHARS = [
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.",
];

const SECRET = "c2VjcmV0IGZvciB0aGUgb3JhY2xlIG9ubHkgMTIzNA==";
const PASSWORDS = ["hunter2", "pässwörd 🔐", "  padded  "];
const SECRETS = [SECRET, "0123456789abcdef0123456789abcdef"];

const PROTOS = [null, "http", "https", "https,http", "http, https"];
const INSTANCE = "Home lab";
const NO_STORE = "private, no-store";

// Each planted cookie, and what the browser then holds as its known browser cookie.
const PLANTS = {
  foreign: "none",
  renamed: "none",
  garbage: "none",
  "foreign known browser": "fake",
  "session as known browser": "fake",
  "known browser as session": "none",
} as const;
type Plant = keyof typeof PLANTS;

function isPlant(name: string): name is Plant {
  return name in PLANTS;
}

type Step =
  | {
      kind: "login";
      candidate: "password" | "wrong" | "empty" | "missing";
      forwardedProto: string | null;
    }
  | { kind: "guesses"; count: number; from: "bot" | "browser" }
  | { kind: "logout"; forwardedProto: string | null }
  | { kind: "request"; method: "GET" | "POST" }
  | { kind: "page" }
  | { kind: "advance"; seconds: number }
  | {
      kind: "plant";
      cookie: Plant;
      garbage: string;
    };

interface History {
  auth: AdminAuth | null;
  instanceName: string | null;
  steps: Step[];
}

const forwardedProto = fc.constantFrom(...PROTOS);
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("login"),
      candidate: fc.constantFrom("password", "wrong", "empty", "missing"),
      forwardedProto,
    }),
  },
  fc.record({
    kind: fc.constant("guesses"),
    count: fc.integer({ min: 1, max: 12 }),
    from: fc.constantFrom("bot", "browser"),
  }),
  fc.record({ kind: fc.constant("logout"), forwardedProto }),
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("request"),
      method: fc.constantFrom("GET", "POST"),
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("page") }) },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("advance"),
      seconds: fc.oneof(
        fc.constantFrom(
          1,
          RECOVERY - 1,
          RECOVERY,
          86_400,
          THIRTY_DAYS - 1,
          THIRTY_DAYS,
        ),
        fc.integer({ min: 0, max: FREE_ATTEMPTS * RECOVERY }),
        fc.integer({ min: 0, max: 2 * THIRTY_DAYS }),
      ),
    }),
  },
  fc.record({
    kind: fc.constant("plant"),
    cookie: fc.constantFrom(...Object.keys(PLANTS).filter(isPlant)),
    garbage: fc.string({ unit: fc.constantFrom(...TOKEN_CHARS) }),
  }),
);

const arbitrary: fc.Arbitrary<History> = fc.record({
  auth: fc.oneof(fc.constant(null), {
    weight: 3,
    arbitrary: fc.record({
      password: fc.constantFrom(...PASSWORDS),
      secret: fc.constantFrom(...SECRETS),
    }),
  }),
  instanceName: fc.option(fc.constantFrom(INSTANCE, "nas")),
  steps: fc.array(step, { maxLength: 10 }),
});

const STATES = [
  "open dashboard allowed",
  "logged-in request allowed",
  "request without a session rejected",
  "expired session rejected",
  "planted cookie rejected",
  "request after logout rejected",
  "wrong password refused",
  "guess blocked",
  "right password blocked",
  "login after a block",
  "known browser let in during an attack",
  "known browser blocked by its own guesses",
  "fake known browser blocked",
  "secure cookie over HTTPS",
  "plain cookie over HTTP",
  "guarded page rendered",
  "guarded page redirected",
] as const;
type State = (typeof STATES)[number];

function candidateText(
  candidate: Exclude<Extract<Step, { kind: "login" }>["candidate"], "missing">,
  auth: AdminAuth | null,
) {
  if (candidate === "password") {
    return auth?.password ?? "";
  }
  return candidate === "wrong" ? WRONG : "";
}

function isHttps(proto: string | null) {
  return proto?.split(",")[0]?.trim() === "https";
}

const WRONG_PASSWORD = "Wrong password";
const BLOCKED = "Too many attempts. Try again later.";
const MISSING_PROCEDURE = 404;

interface Expected {
  observations: ExpectedObservation[];
  states: State[];
}

const ACCESS = "access";
const LOGIN = "login";
const ATTEMPTS = "login attempts";
const COOKIE_LAW = "login cookies";
const TITLE = "page title";

type Session =
  { kind: "none" | "planted" | "logged out" } | { kind: "login"; at: number };

const DENIALS = {
  login: "expired session rejected",
  planted: "planted cookie rejected",
  "logged out": "request after logout rejected",
  none: "request without a session rejected",
} satisfies Record<Session["kind"], State>;

function model({ auth, instanceName, steps }: History): Expected {
  const expected: Expected = { observations: [], states: [] };
  const observe = (checkpoint: string, law: string, value: unknown) =>
    expected.observations.push({ checkpoint, law, value });
  const enter = (state: State) => expected.states.push(state);
  let now = START;
  let session: Session = { kind: "none" };
  let knownCookie: "valid" | "none" | "fake" = "none";
  const limits = {
    known: { credit: FREE_ATTEMPTS * RECOVERY, wasBlocked: false },
    unknown: { credit: FREE_ATTEMPTS * RECOVERY, wasBlocked: false },
  };

  for (const [index, s] of steps.entries()) {
    const checkpoint = `${index}:${s.kind}`;
    if (s.kind === "advance") {
      now += s.seconds;
      for (const limit of Object.values(limits)) {
        limit.credit = Math.min(
          limit.credit + s.seconds,
          FREE_ATTEMPTS * RECOVERY,
        );
      }
      continue;
    }
    if (s.kind === "plant") {
      session = { kind: "planted" };
      knownCookie = PLANTS[s.cookie];
      continue;
    }
    if (s.kind === "logout") {
      session = { kind: "logged out" };
      observe(checkpoint, COOKIE_LAW, {
        redirect: "/login",
        writes: [{ name: COOKIE, deleted: true, path: "/" }],
      });
      continue;
    }
    if (s.kind === "request" || s.kind === "page") {
      let allowed = true;
      if (!auth) {
        enter("open dashboard allowed");
      } else if (session.kind === "login" && now - session.at < THIRTY_DAYS) {
        enter("logged-in request allowed");
      } else {
        allowed = false;
        enter(DENIALS[session.kind]);
      }
      if (s.kind === "page" && auth) {
        enter(allowed ? "guarded page rendered" : "guarded page redirected");
      }
      if (s.kind === "page") {
        observe(
          `${checkpoint}:title`,
          TITLE,
          allowed && instanceName ? `BlockyUI @ ${instanceName}` : "BlockyUI",
        );
        observe(
          checkpoint,
          ACCESS,
          allowed
            ? { state: "rendered", writes: [] }
            : { redirect: "/login", writes: [] },
        );
      } else {
        observe(checkpoint, ACCESS, {
          status: allowed ? MISSING_PROCEDURE : 401,
          cacheControl: NO_STORE,
        });
      }
      continue;
    }

    if (s.kind === "guesses") {
      const limit =
        limits[
          s.from === "browser" && knownCookie === "valid" ? "known" : "unknown"
        ];
      const checked = Math.min(s.count, Math.floor(limit.credit / RECOVERY));
      if (auth) {
        limit.credit -= checked * RECOVERY;
        if (checked < s.count) {
          limit.wasBlocked = true;
          enter("guess blocked");
        }
      }
      observe(
        checkpoint,
        ATTEMPTS,
        auth
          ? { "/": 0, [WRONG_PASSWORD]: checked, [BLOCKED]: s.count - checked }
          : { "/": s.count, [WRONG_PASSWORD]: 0, [BLOCKED]: 0 },
      );
      continue;
    }

    if (!auth) {
      observe(checkpoint, LOGIN, { redirect: "/", writes: [] });
      continue;
    }
    const limit = limits[knownCookie === "valid" ? "known" : "unknown"];
    if (limit.credit < RECOVERY) {
      limit.wasBlocked = true;
      enter(
        s.candidate === "password" ? "right password blocked" : "guess blocked",
      );
      if (knownCookie === "valid") {
        enter("known browser blocked by its own guesses");
      }
      if (knownCookie === "fake") {
        enter("fake known browser blocked");
      }
      observe(checkpoint, ATTEMPTS, { state: { error: BLOCKED }, writes: [] });
      continue;
    }
    const text =
      s.candidate === "missing" ? undefined : candidateText(s.candidate, auth);
    if (text !== auth.password) {
      limit.credit -= RECOVERY;
      enter("wrong password refused");
      observe(checkpoint, LOGIN, {
        state: { error: WRONG_PASSWORD },
        writes: [],
      });
      continue;
    }

    session = { kind: "login", at: now };
    if (limit.wasBlocked) {
      enter("login after a block");
    }
    if (knownCookie === "valid" && limits.unknown.credit < RECOVERY) {
      enter("known browser let in during an attack");
    }
    knownCookie = "valid";
    const secure = isHttps(s.forwardedProto);
    enter(secure ? "secure cookie over HTTPS" : "plain cookie over HTTP");
    observe(checkpoint, COOKIE_LAW, {
      redirect: "/",
      writes: loginCookies(secure),
    });
  }
  return expected;
}

function loginCookies(secure: boolean) {
  const options = { httpOnly: true, sameSite: "lax", path: "/", secure };
  return [
    { name: COOKIE, deleted: false, ...options, maxAge: THIRTY_DAYS },
    { name: KNOWN_COOKIE, deleted: false, ...options, maxAge: KNOWN_FOR },
  ];
}

function yaml({ auth, instanceName }: History) {
  const lines = ["servers:", "  nas:", "    url: http://blocky.test:4000"];
  if (instanceName) {
    lines.push(`instanceName: ${JSON.stringify(instanceName)}`);
  }
  if (auth) {
    lines.push(
      "auth:",
      `  password: ${JSON.stringify(auth.password)}`,
      `  secret: ${JSON.stringify(auth.secret)}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function written() {
  const writes = request.state.writes.map(({ name, deleted, options }) =>
    deleted
      ? { name, deleted, path: options.path }
      : { name, deleted, ...options },
  );
  for (const write of request.state.writes) {
    if (write.deleted) {
      request.state.jar.delete(write.name);
    } else {
      request.state.jar.set(write.name, write.value);
    }
  }
  request.state.writes = [];
  return writes;
}

function failure(error: unknown) {
  return { error: error instanceof Error ? error.message : String(error) };
}

function base(history: History): History {
  return { ...history, steps: history.steps.slice(0, 5) };
}

const AUTH: AdminAuth = { password: "hunter2", secret: SECRET };

function protectedBy(history: History, ...steps: Step[]): History {
  return {
    auth: AUTH,
    instanceName: INSTANCE,
    steps: [...steps, ...base(history).steps],
  };
}

const login = (
  candidate: Extract<Step, { kind: "login" }>["candidate"] = "password",
  proto: string | null = null,
): Step => ({ kind: "login", candidate, forwardedProto: proto });
const advance = (seconds: number): Step => ({ kind: "advance", seconds });
const guesses = (
  count: number,
  from: Extract<Step, { kind: "guesses" }>["from"] = "bot",
): Step => ({ kind: "guesses", count, from });
const logout: Step = { kind: "logout", forwardedProto: null };
const plant = (cookie: Plant): Step => ({
  kind: "plant",
  cookie,
  garbage: "",
});
const get: Step = { kind: "request", method: "GET" };

oracleProperty({
  id: "admin-access",
  owns: [
    "src/app/api/trpc/[trpc]/route.ts#handler",
    "src/app/layout.tsx#generateMetadata",
    "src/app/login/actions.ts",
    "src/app/page.tsx#HomePage",
    "src/server/auth/index.ts",
    "src/server/auth/login-attempts.ts",
    "src/server/auth/session.ts#knownBrowserToken",
    "src/server/auth/session.ts#unixSeconds",
  ],
  law: {
    statement:
      "With no auth block configured, every API request reaches tRPC and login just redirects home. With one configured, the API answers 401 and the dashboard redirects to /login unless the browser holds a session cookie from a successful login less than 30 days ago that no logout has cleared. Login succeeds only with the configured password. A wrong password returns an error state and sets nothing. Browsers that logged in before share ten attempts, and everyone else shares another ten, so guesses from one group never use up the other's. A browser counts as known from its first login on, through logouts and expired sessions, and only while it holds the cookie that login set for this password and secret. A wrong password uses an attempt up, and one comes back every 30 seconds. With none left, every login from that group is refused, even with the right password, and a refused login uses nothing up. Sending guesses at the same time doesn't get more of them checked. The session cookie lasts 30 days and the known browser cookie 400, the most Chrome allows. Both are HttpOnly, SameSite=Lax, Path=/, and Secure exactly when the first x-forwarded-proto value is https. The known browser cookie never works as a session. Every API response, allowed or not, carries Cache-Control: private, no-store. The page title names the instance only for someone who is let in.",
    authority:
      "Admin password design by Gabe Duarte (@GabeDuarteM), 2026-12-20, and login limit, 2026-12-22. The separate limit for known browsers follows OWASP's device cookies, which keep a guessing bot from locking the owner out. Environment variable configuration is deprecated, so auth is YAML only. No-store keeps shared caches from serving an authenticated response without the session check (RFC 9111 section 7.3).",
    limits:
      "Next's cookies(), headers() and redirect() are replaced by a fake request scope that records cookie writes, and the browser keeps every cookie it is given, so expiry is the server's alone. One server, no demo mode, and only valid auth blocks written inline, since reading and validating them is admin-auth-configuration's law. Requests name a procedure that does not exist, so an allowed request ends in tRPC's 404. The dashboard page and generateMetadata are called directly, so the page's JSX is never rendered and fonts are stubbed. Token forgery is covered by admin-session.",
  },
  histories: {
    arbitrary,
    fixedSeeds: [1],
    runs: 30,
    bases: 2,
    states: [...STATES],
    constructed: [
      {
        name: "open dashboard",
        enters: ["open dashboard allowed"],
        build: (history) => ({
          ...base(history),
          auth: null,
          steps: [get, ...base(history).steps],
        }),
      },
      {
        name: "login then request",
        enters: ["logged-in request allowed", "plain cookie over HTTP"],
        build: (history) => protectedBy(history, login(), get),
      },
      {
        name: "page before and after login",
        enters: ["guarded page redirected", "guarded page rendered"],
        build: (history) =>
          protectedBy(history, { kind: "page" }, login(), {
            kind: "page",
          }),
      },
      {
        name: "request with no cookie",
        enters: ["request without a session rejected"],
        build: (history) => protectedBy(history, get),
      },
      {
        name: "session past 30 days",
        enters: ["expired session rejected"],
        build: (history) =>
          protectedBy(history, login(), advance(THIRTY_DAYS), get),
      },
      {
        name: "planted cookie",
        enters: ["planted cookie rejected"],
        build: (history) => protectedBy(history, plant("foreign"), get),
      },
      {
        name: "logout",
        enters: ["request after logout rejected"],
        build: (history) => protectedBy(history, login(), logout, get),
      },
      {
        name: "wrong password",
        enters: ["wrong password refused"],
        build: (history) => protectedBy(history, login("wrong"), get),
      },
      {
        name: "eleven guesses at once",
        enters: ["guess blocked", "right password blocked"],
        build: (history) =>
          protectedBy(history, guesses(FREE_ATTEMPTS + 1), login(), get),
      },
      {
        name: "login once an attempt comes back",
        enters: ["right password blocked", "login after a block"],
        build: (history) =>
          protectedBy(
            history,
            guesses(FREE_ATTEMPTS),
            advance(RECOVERY - 1),
            login(),
            advance(1),
            login(),
          ),
      },
      {
        name: "owner logs back in while a bot guesses",
        enters: ["known browser let in during an attack"],
        build: (history) =>
          protectedBy(
            history,
            login(),
            logout,
            guesses(FREE_ATTEMPTS + 1),
            login(),
          ),
      },
      {
        name: "known browser guesses too often",
        enters: ["known browser blocked by its own guesses"],
        build: (history) =>
          protectedBy(
            history,
            login(),
            guesses(FREE_ATTEMPTS + 1, "browser"),
            login(),
          ),
      },
      {
        name: "bot with another install's known browser cookie",
        enters: ["fake known browser blocked"],
        build: (history) =>
          protectedBy(
            history,
            plant("foreign known browser"),
            guesses(FREE_ATTEMPTS + 1),
            login(),
          ),
      },
      {
        name: "session used as a known browser cookie",
        enters: ["fake known browser blocked"],
        build: (history) =>
          protectedBy(
            history,
            plant("session as known browser"),
            guesses(FREE_ATTEMPTS + 1),
            login(),
          ),
      },
      {
        name: "known browser cookie used as a session",
        enters: ["planted cookie rejected"],
        build: (history) =>
          protectedBy(history, plant("known browser as session"), get),
      },
      {
        name: "login over HTTPS behind a proxy",
        enters: ["secure cookie over HTTPS"],
        build: (history) =>
          protectedBy(history, login("password", "https,http"), get),
      },
    ],
  },
  model,
  reached: (_, __, expected) => expected.states,
  driver: async (history, observe) => {
    const directory = await mkdtemp(join(tmpdir(), "blocky-access-oracle-"));
    vi.useFakeTimers({
      toFake: ["Date", "performance"],
      now: START * 1000,
    });
    request.state.jar.clear();
    request.state.writes = [];
    try {
      const path = join(directory, "blocky-ui.yml");
      await writeFile(path, yaml(history));
      vi.stubEnv("DEMO_MODE", undefined);
      vi.stubEnv("BLOCKY_UI_CONFIG", path);
      vi.resetModules();
      const { GET, POST } = await import("~/app/api/trpc/[trpc]/route");
      const actions = await import("~/app/login/actions");
      const { knownBrowserToken, mintSession } = await import(
        "~/server/auth/session"
      );
      const { default: HomePage } = await import("~/app/page");
      const { generateMetadata } = await import("~/app/layout");
      let now = START;

      const act = async (checkpoint: string, run: () => Promise<unknown>) => {
        try {
          const state = await run();
          observe(checkpoint, { state, writes: written() });
        } catch (error) {
          if (error instanceof request.Redirected) {
            observe(checkpoint, { redirect: error.url, writes: written() });
          } else {
            observe(checkpoint, failure(error));
          }
        }
      };

      for (const [index, s] of history.steps.entries()) {
        const checkpoint = `${index}:${s.kind}`;
        if (s.kind === "advance") {
          now += s.seconds;
          vi.advanceTimersByTime(s.seconds * 1000);
        } else if (s.kind === "plant") {
          request.state.jar.clear();
          const real = history.auth ?? FOREIGN;
          const foreign = { ...real, secret: FOREIGN.secret };
          const planted = {
            garbage: [COOKIE, s.garbage],
            foreign: [COOKIE, mintSession(foreign, now)],
            renamed: [`${COOKIE}-old`, mintSession(real, now)],
            "foreign known browser": [KNOWN_COOKIE, knownBrowserToken(foreign)],
            "session as known browser": [KNOWN_COOKIE, mintSession(real, now)],
            "known browser as session": [COOKIE, knownBrowserToken(real)],
          } satisfies Record<typeof s.cookie, [string, string]>;
          const [name, value] = planted[s.cookie];
          request.state.jar.set(name, value);
        } else if (s.kind === "page") {
          // biome-ignore lint/performance/noAwaitInLoops: Each step acts on the cookies and clock the previous step left.
          observe(`${checkpoint}:title`, (await generateMetadata()).title);
          await act(checkpoint, async () => {
            await HomePage();
            return "rendered";
          });
        } else if (s.kind === "guesses") {
          const form = new FormData();
          form.set("password", WRONG);
          const { jar } = request.state;
          if (s.from === "bot") {
            request.state.jar = new Map();
          }
          const outcomes = await Promise.all(
            Array.from({ length: s.count }, () =>
              actions.login(undefined, form).then(
                (state) => state?.error,
                (error: unknown) =>
                  error instanceof request.Redirected
                    ? error.url
                    : failure(error).error,
              ),
            ),
          );
          request.state.jar = jar;
          const tally: Record<string, number> = {
            "/": 0,
            [WRONG_PASSWORD]: 0,
            [BLOCKED]: 0,
          };
          for (const outcome of outcomes) {
            tally[String(outcome)] = (tally[String(outcome)] ?? 0) + 1;
          }
          observe(checkpoint, tally);
        } else if (s.kind === "logout") {
          request.state.proto = s.forwardedProto;
          await act(checkpoint, actions.logout);
        } else if (s.kind === "login") {
          request.state.proto = s.forwardedProto;
          const form = new FormData();
          if (s.candidate !== "missing") {
            form.set("password", candidateText(s.candidate, history.auth));
          }
          await act(checkpoint, () => actions.login(undefined, form));
        } else {
          const handler = s.method === "GET" ? GET : POST;
          try {
            const response = await handler(
              new NextRequest("http://blocky-ui.test/api/trpc/oracle.missing", {
                method: s.method,
                headers:
                  s.method === "POST"
                    ? { "content-type": "application/json" }
                    : undefined,
                body: s.method === "POST" ? "{}" : undefined,
              }),
            );
            observe(checkpoint, {
              status: response.status,
              cacheControl: response.headers.get("cache-control"),
            });
          } catch (error) {
            observe(checkpoint, failure(error));
          }
        }
      }
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  },
  check: (_, trace, expected) =>
    checkObservations(ACCESS, trace, expected.observations),
  calibrations: [
    {
      name: "an expired session still reaches tRPC",
      law: ACCESS,
      history: { constructed: "session past 30 days" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "2:request"
            ? {
                ...item,
                value: { status: MISSING_PROCEDURE, cacheControl: NO_STORE },
              }
            : item,
        ),
    },
    {
      name: "a response without Cache-Control",
      law: ACCESS,
      history: { constructed: "login then request" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "1:request"
            ? {
                ...item,
                value: { status: MISSING_PROCEDURE, cacheControl: null },
              }
            : item,
        ),
    },
    {
      name: "the instance name shows before login",
      law: TITLE,
      history: { constructed: "page before and after login" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "0:page:title"
            ? { ...item, value: `BlockyUI @ ${INSTANCE}` }
            : item,
        ),
    },
    {
      name: "the cookie is always Secure",
      law: COOKIE_LAW,
      history: { constructed: "login then request" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "0:login"
            ? {
                ...item,
                value: {
                  redirect: "/",
                  writes: loginCookies(true),
                },
              }
            : item,
        ),
    },
    {
      name: "guesses sent together are all checked",
      law: ATTEMPTS,
      history: { constructed: "eleven guesses at once" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "0:guesses"
            ? {
                ...item,
                value: {
                  "/": 0,
                  [WRONG_PASSWORD]: FREE_ATTEMPTS + 1,
                  [BLOCKED]: 0,
                },
              }
            : item,
        ),
    },
    {
      name: "a bot's guesses lock the owner out",
      law: COOKIE_LAW,
      history: { constructed: "owner logs back in while a bot guesses" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "3:login"
            ? { ...item, value: { state: { error: BLOCKED }, writes: [] } }
            : item,
        ),
    },
    {
      name: "a wrong password logs in",
      law: LOGIN,
      history: { constructed: "wrong password" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "0:login"
            ? { ...item, value: { redirect: "/", writes: [] } }
            : item,
        ),
    },
  ],
});
