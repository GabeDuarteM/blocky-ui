import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { makeEntry, setupSqlite } from "./setup";

const replacement = "\uFFFD";
const decode = (bytes: number[]) => Buffer.from(bytes).toString("utf8");

oracleProperty({
  id: "sqlite-client-names",
  owns: ["src/server/logs/sqlite/provider.ts#compareIgnoringCase"],
  law: {
    statement:
      "Filtering SQLite clients matches the decoded name shown in the query log, including replacement characters for malformed UTF-8.",
    authority: "The query log's literal case-insensitive client filter.",
    limits: "Nonempty client names without NUL bytes.",
  },
  histories: {
    arbitrary: fc.record({
      bytes: fc.array(fc.integer({ min: 1, max: 255 }), {
        minLength: 1,
        maxLength: 16,
      }),
      client: fc.constantFrom(replacement, "k", "Ä", "%", "_"),
    }),
    fixedSeeds: [1],
    runs: 16,
    bases: 2,
    fixed: [
      {
        name: "stray continuation byte in a client name",
        history: { bytes: [0x80], client: replacement },
      },
    ],
    states: ["replacement character matches"],
    constructed: [
      {
        name: "invalid byte before a client name",
        enters: ["replacement character matches"],
        build: ({ bytes }) => ({
          bytes: [0xff, ...bytes.slice(0, 15)],
          client: replacement,
        }),
      },
    ],
  },
  reached: ({ bytes, client }) =>
    client === replacement && decode(bytes).includes(client)
      ? ["replacement character matches"]
      : [],
  model: ({ bytes, client }) => {
    const name = decode(bytes);
    return name.toLowerCase().includes(client.toLowerCase()) ? [name] : [];
  },
  driver: async ({ bytes, client }, observe) => {
    const { provider, directory, filePath } = setupSqlite([makeEntry()]);
    try {
      using db = new DatabaseSync(filePath);
      db.prepare("UPDATE log_entries SET client_name = CAST(? AS TEXT)").run(
        Uint8Array.from(bytes),
      );
      const page = await provider.getQueryLogs({ client, limit: 1, offset: 0 });
      observe(
        "names",
        page.items.map((row) => row.clientName),
      );
    } finally {
      await provider.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
  check: (_, trace, expected) =>
    differs("names", "sqlite-client-names", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "skips a malformed client",
      law: "sqlite-client-names",
      history: { fixed: "stray continuation byte in a client name" },
      corrupt: (trace) => trace.map((item) => ({ ...item, value: [] })),
    },
  ],
});
