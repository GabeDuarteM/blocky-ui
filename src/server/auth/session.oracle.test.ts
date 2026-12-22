import { oracleProperty } from "@tanstack/oracles";
import fc from "fast-check";
import {
  mintSession,
  passwordMatches,
  verifySession,
} from "~/server/auth/session";
import type { AdminAuth } from "~/server/config/schema";
import type { ExpectedObservation } from "~/test/oracles";
import { checkObservations } from "~/test/oracles";

const THIRTY_DAYS = 30 * 24 * 60 * 60;
const PASSWORDS = ["correct horse", "Correct horse", "pässwörd 🔐", "x"];
const SECRETS = [
  "k1Yt0E6Jx9mPq2Rv8sLw4Zb7Nc3Hd5Ga",
  "k1Yt0E6Jx9mPq2Rv8sLw4Zb7Nc3Hd5Gb",
  "sëcrët wïth späcës 🔑 and more text",
];
const ALPHABET = [
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.",
];

// `repad` flips the lowest bit of the last character, which a base64url
// decoder ignores for a 32-byte signature, so it catches signature checks that
// compare decoded bytes instead of the exact text.
type Tamper =
  | { kind: "replace" | "insert" | "delete"; at: number; char: string }
  | { kind: "append"; char: string }
  | { kind: "repad" };

type Against = { kind: "own" } | { kind: "other"; auth: AdminAuth };

type Step =
  | { kind: "mint"; auth: AdminAuth }
  | { kind: "advance"; seconds: number }
  | {
      kind: "verify";
      token: number;
      against: Against;
      tamper: Tamper | null;
    }
  | {
      kind: "forge";
      expiry: number | null;
      signature: string;
      auth: AdminAuth;
    }
  | { kind: "login"; candidate: Candidate; password: string };

type Candidate =
  | string
  | {
      base: { kind: "own" } | { kind: "other"; password: string };
      edit: keyof typeof EDITS;
    };

interface History {
  start: number;
  steps: Step[];
}

const anyPassword = fc.constantFrom(...PASSWORDS);
const anyAuth = fc.record({
  password: anyPassword,
  secret: fc.constantFrom(...SECRETS),
});
const against: fc.Arbitrary<Against> = fc.oneof(
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("own") }) },
  fc.record({ kind: fc.constant("other"), auth: anyAuth }),
);
const char = fc.constantFrom(...ALPHABET);
const anyTamper: fc.Arbitrary<Tamper | null> = fc.oneof(
  { weight: 3, arbitrary: fc.constant(null) },
  fc.record({
    kind: fc.constantFrom("replace", "insert", "delete"),
    at: fc.nat(),
    char,
  }),
  fc.record({ kind: fc.constant("append"), char }),
  fc.record({ kind: fc.constant("repad") }),
);
const EDITS = {
  same: (value: string) => value,
  "trailing space": (value: string) => `${value} `,
  "last character dropped": (value: string) => value.slice(0, -1),
  uppercased: (value: string) => value.toUpperCase(),
};
const anyCandidate: fc.Arbitrary<Candidate> = fc.oneof(
  fc.record({
    base: fc.oneof(
      { weight: 2, arbitrary: fc.record({ kind: fc.constant("own") }) },
      fc.record({ kind: fc.constant("other"), password: anyPassword }),
    ),
    edit: fc.constantFrom(...Object.keys(EDITS).filter(isEdit)),
  }),
  fc.string(),
);

function isEdit(name: string): name is keyof typeof EDITS {
  return name in EDITS;
}

function candidateText(value: Candidate, password: string) {
  if (typeof value === "string") {
    return value;
  }
  return EDITS[value.edit](
    value.base.kind === "own" ? password : value.base.password,
  );
}

function forgedText({
  expiry,
  signature,
}: {
  expiry: number | null;
  signature: string;
}) {
  return expiry === null ? signature : `${expiry}.${signature}`;
}

const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 2,
    arbitrary: fc.record({ kind: fc.constant("mint"), auth: anyAuth }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("advance"),
      seconds: fc.oneof(
        fc.constantFrom(1, 86_400, THIRTY_DAYS - 1, THIRTY_DAYS),
        fc.integer({ min: 0, max: 2 * THIRTY_DAYS }),
      ),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("verify"),
      token: fc.nat(),
      against,
      tamper: anyTamper,
    }),
  },
  fc.record({
    kind: fc.constant("forge"),
    expiry: fc.option(fc.integer({ min: 1, max: 9_999_999_999 }), {
      nil: null,
    }),
    signature: fc.oneof(
      fc.string(),
      fc.string({ unit: char, minLength: 43, maxLength: 43 }),
    ),
    auth: anyAuth,
  }),
  fc.record({
    kind: fc.constant("login"),
    candidate: anyCandidate,
    password: anyPassword,
  }),
);

function tampered(token: string, edit: Tamper | null) {
  if (!edit) {
    return token;
  }
  if (edit.kind === "append") {
    return token + edit.char;
  }
  if (edit.kind === "repad") {
    const last = ALPHABET.indexOf(token.at(-1) ?? "");
    return token.slice(0, -1) + ALPHABET[last % 2 === 0 ? last + 1 : last - 1];
  }
  const at = edit.at % (token.length + (edit.kind === "insert" ? 1 : 0));
  if (edit.kind === "insert") {
    return token.slice(0, at) + edit.char + token.slice(at);
  }
  if (edit.kind === "delete") {
    return token.slice(0, at) + token.slice(at + 1);
  }
  const replacement =
    edit.char === token[at]
      ? ALPHABET[(ALPHABET.indexOf(edit.char) + 1) % ALPHABET.length]
      : edit.char;
  return token.slice(0, at) + replacement + token.slice(at + 1);
}

const STATES = [
  "live session accepted",
  "accepted in its last second",
  "expired session rejected",
  "other password rejected",
  "other secret rejected",
  "tampered token rejected",
  "forged string rejected",
  "right password accepted",
  "wrong password rejected",
] as const;
type State = (typeof STATES)[number];

interface Expected {
  observations: ExpectedObservation[];
  states: State[];
}

const ACCEPTANCE = "session acceptance";
const PASSWORD_CHECK = "password check";

function model({ start, steps }: History): Expected {
  let now = start;
  const tokens: { auth: AdminAuth; mintedAt: number }[] = [];
  const expected: Expected = { observations: [], states: [] };
  const record = (
    checkpoint: string,
    law: string,
    value: boolean,
    state: State,
  ) => {
    expected.observations.push({ checkpoint, law, value });
    expected.states.push(state);
  };

  for (const [index, s] of steps.entries()) {
    const checkpoint = `${index}:${s.kind}`;
    if (s.kind === "mint") {
      tokens.push({ auth: s.auth, mintedAt: now });
      expected.observations.push({
        checkpoint,
        law: ACCEPTANCE,
        value: "minted",
      });
    } else if (s.kind === "advance") {
      now += s.seconds;
    } else if (s.kind === "forge") {
      record(checkpoint, ACCEPTANCE, false, "forged string rejected");
    } else if (s.kind === "login") {
      const matches = candidateText(s.candidate, s.password) === s.password;
      record(
        checkpoint,
        PASSWORD_CHECK,
        matches,
        matches ? "right password accepted" : "wrong password rejected",
      );
    } else {
      const token = tokens[s.token % tokens.length];
      if (!token) {
        continue;
      }
      const age = now - token.mintedAt;
      const auth = s.against.kind === "other" ? s.against.auth : token.auth;
      if (age >= THIRTY_DAYS) {
        record(checkpoint, ACCEPTANCE, false, "expired session rejected");
      } else if (auth.password !== token.auth.password) {
        record(checkpoint, ACCEPTANCE, false, "other password rejected");
      } else if (auth.secret !== token.auth.secret) {
        record(checkpoint, ACCEPTANCE, false, "other secret rejected");
      } else if (s.tamper) {
        record(checkpoint, ACCEPTANCE, false, "tampered token rejected");
      } else {
        record(
          checkpoint,
          ACCEPTANCE,
          true,
          age === THIRTY_DAYS - 1
            ? "accepted in its last second"
            : "live session accepted",
        );
      }
    }
  }
  return expected;
}

const [first = "", second = ""] = PASSWORDS;
const [firstSecret = "", secondSecret = ""] = SECRETS;
const FIRST: AdminAuth = { password: first, secret: firstSecret };
const START = 1_800_000_000;

function mintedThen(history: History, ...steps: Step[]): History {
  return {
    ...history,
    steps: [
      { kind: "mint", auth: FIRST },
      ...steps,
      ...history.steps.slice(0, 6),
    ],
  };
}

const verifyFirst = (
  tamper: Tamper | null = null,
  auth: AdminAuth = FIRST,
): Step => ({
  kind: "verify",
  token: 0,
  against: { kind: "other", auth },
  tamper,
});

const EXPIRY_PUSHED_OUT = "expiry pushed out with the signature kept";
const REPADDED = "signature re-encoded with different unused bits";
const LAST_SECOND = "one second before expiry, then at expiry";
const EXTRA_SEGMENT = "real token with an empty segment appended";

oracleProperty({
  id: "admin-session",
  owns: [
    "src/server/auth/session.ts#mintSession",
    "src/server/auth/session.ts#verifySession",
    "src/server/auth/session.ts#passwordMatches",
  ],
  law: {
    statement:
      "A session token is accepted exactly when it was minted with the same secret and the same password and less than 30 days have passed since. Every other string is rejected, including any edit of a real token. A login candidate matches exactly when it equals the password.",
    authority:
      "Admin password design by Gabe Duarte (@GabeDuarteM), 2026-12-20: one shared password and a user-provided signing secret, 30-day sessions, changing either one ends every session.",
    limits:
      "Time in whole seconds, as the token stores it. Tokens are compared with only one edit applied. The cookie, the route and configuration are covered by the admin-access oracle.",
  },
  histories: {
    arbitrary: fc.record({
      start: fc.integer({ min: START, max: START + THIRTY_DAYS }),
      steps: fc.array(step, { maxLength: 10 }),
    }),
    fixedSeeds: [1],
    runs: 40,
    bases: 2,
    states: [...STATES],
    fixed: [
      {
        name: EXPIRY_PUSHED_OUT,
        history: {
          start: START,
          steps: [
            { kind: "mint", auth: FIRST },
            verifyFirst({ kind: "replace", at: 0, char: "9" }),
            { kind: "advance", seconds: THIRTY_DAYS },
            verifyFirst({ kind: "replace", at: 0, char: "9" }),
          ],
        },
        enters: ["tampered token rejected", "expired session rejected"],
      },
      {
        name: REPADDED,
        history: {
          start: START,
          steps: [
            { kind: "mint", auth: FIRST },
            verifyFirst({ kind: "repad" }),
          ],
        },
        enters: ["tampered token rejected"],
      },
      {
        name: EXTRA_SEGMENT,
        history: {
          start: START,
          steps: [
            { kind: "mint", auth: FIRST },
            verifyFirst({ kind: "append", char: "." }),
          ],
        },
        enters: ["tampered token rejected"],
      },
      {
        name: LAST_SECOND,
        history: {
          start: START,
          steps: [
            { kind: "mint", auth: FIRST },
            { kind: "advance", seconds: THIRTY_DAYS - 1 },
            verifyFirst(),
            { kind: "advance", seconds: 1 },
            verifyFirst(),
          ],
        },
        enters: ["accepted in its last second", "expired session rejected"],
      },
    ],
    constructed: [
      {
        name: "fresh token",
        enters: ["live session accepted"],
        build: (history) => mintedThen(history, verifyFirst()),
      },
      {
        name: "token from another password",
        enters: ["other password rejected"],
        build: (history) =>
          mintedThen(
            history,
            verifyFirst(null, { ...FIRST, password: second }),
          ),
      },
      {
        name: "token from another secret",
        enters: ["other secret rejected"],
        build: (history) =>
          mintedThen(
            history,
            verifyFirst(null, { ...FIRST, secret: secondSecret }),
          ),
      },
      {
        name: "edited token",
        enters: ["tampered token rejected"],
        build: (history) =>
          mintedThen(
            history,
            verifyFirst({ kind: "delete", at: 3, char: "A" }),
          ),
      },
      {
        name: "token past 30 days",
        enters: ["expired session rejected"],
        build: (history) =>
          mintedThen(
            history,
            { kind: "advance", seconds: THIRTY_DAYS + 1 },
            verifyFirst(),
          ),
      },
      {
        name: "last second",
        enters: ["accepted in its last second"],
        build: (history) =>
          mintedThen(
            history,
            { kind: "advance", seconds: THIRTY_DAYS - 1 },
            verifyFirst(),
          ),
      },
      {
        name: "made-up token",
        enters: ["forged string rejected"],
        build: (history) => ({
          ...history,
          steps: [
            {
              kind: "forge",
              expiry: START + THIRTY_DAYS,
              signature: "",
              auth: FIRST,
            },
            ...history.steps.slice(0, 7),
          ],
        }),
      },
      {
        name: "login attempts",
        enters: ["right password accepted", "wrong password rejected"],
        build: (history) => ({
          ...history,
          steps: [
            {
              kind: "login",
              candidate: { base: { kind: "own" }, edit: "same" },
              password: first,
            },
            {
              kind: "login",
              candidate: { base: { kind: "own" }, edit: "uppercased" },
              password: first,
            },
            ...history.steps.slice(0, 6),
          ],
        }),
      },
    ],
  },
  model,
  reached: (_, __, expected) => expected.states,
  driver: ({ start, steps }, observe) => {
    let now = start;
    const tokens: { token: string; auth: AdminAuth }[] = [];
    for (const [index, s] of steps.entries()) {
      const checkpoint = `${index}:${s.kind}`;
      try {
        if (s.kind === "mint") {
          const token = mintSession(s.auth, now);
          tokens.push({ token, auth: s.auth });
          observe(checkpoint, "minted");
        } else if (s.kind === "advance") {
          now += s.seconds;
        } else if (s.kind === "forge") {
          observe(checkpoint, verifySession(forgedText(s), s.auth, now));
        } else if (s.kind === "login") {
          observe(
            checkpoint,
            passwordMatches(candidateText(s.candidate, s.password), s.password),
          );
        } else {
          const minted = tokens[s.token % tokens.length];
          if (minted) {
            observe(
              checkpoint,
              verifySession(
                tampered(minted.token, s.tamper),
                s.against.kind === "other" ? s.against.auth : minted.auth,
                now,
              ),
            );
          }
        }
      } catch (error) {
        observe(checkpoint, { error: String(error) });
        return;
      }
    }
  },
  check: (_, trace, expected) =>
    checkObservations(ACCEPTANCE, trace, expected.observations),
  calibrations: [
    {
      name: "expiry is ignored",
      law: ACCEPTANCE,
      history: { fixed: LAST_SECOND },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "4:verify" ? { ...item, value: true } : item,
        ),
    },
    {
      name: "a token from another password is accepted",
      law: ACCEPTANCE,
      history: { constructed: "token from another password" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "1:verify" ? { ...item, value: true } : item,
        ),
    },
    {
      name: "the secret is ignored",
      law: ACCEPTANCE,
      history: { constructed: "token from another secret" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "1:verify" ? { ...item, value: true } : item,
        ),
    },
    {
      name: "a pushed-out expiry is accepted",
      law: ACCEPTANCE,
      history: { fixed: EXPIRY_PUSHED_OUT },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "3:verify" ? { ...item, value: true } : item,
        ),
    },
    {
      name: "a near-miss password logs in",
      law: PASSWORD_CHECK,
      history: { constructed: "login attempts" },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "1:login" ? { ...item, value: true } : item,
        ),
    },
  ],
});
