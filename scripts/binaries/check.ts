/// <reference types="bun-types/bun" />

// Each release executable runs this with its own Bun, because FreeBSD and Alpine have no Node.js or Bun in CI.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sleep, spawn, write } from "bun";

const folder = mkdtempSync(join(tmpdir(), "blocky-check-"));
const stylesheet = /\/_next\/static\/[^"]+\.css/u;

async function waitForPage(server: ReturnType<typeof spawn>, base: string) {
  for (
    let attempt = 0;
    attempt < 60 && server.exitCode === null;
    attempt += 1
  ) {
    // biome-ignore lint/performance/noAwaitInLoops: Each attempt waits for the server to start.
    const response = await fetch(base).catch(() => undefined);
    if (response?.ok) {
      return response.text();
    }
    await sleep(1000);
  }
  throw new Error(`The dashboard did not start at ${base}`);
}

async function check(
  port: string,
  settings: Record<string, string>,
  procedure: string,
  expected: string,
) {
  const base = `http://127.0.0.1:${port}`;
  const server = spawn([process.execPath], {
    cwd: folder,
    env: {
      // biome-ignore lint/style/noProcessEnv: The executable inherits the system environment.
      ...process.env,
      BUN_BE_BUN: undefined,
      // Bun turns WebAssembly SIMD off on CPUs without AVX, which many routers and older PCs lack.
      BUN_JSC_useWasmSIMD: "false",
      HOSTNAME: "127.0.0.1",
      PORT: port,
      ...settings,
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  try {
    const page = await waitForPage(server, base);
    const css = page.match(stylesheet)?.[0];
    if (!(css && (await fetch(base + css)).ok)) {
      throw new Error("The dashboard has no styles");
    }
    const input = JSON.stringify({ json: { serverIds: ["default"] } });
    const response = await fetch(
      `${base}/api/trpc/${procedure}?input=${encodeURIComponent(input)}`,
    );
    const body = await response.text();
    if (!body.includes(expected)) {
      throw new Error(`${procedure} returned ${response.status}: ${body}`);
    }
  } finally {
    server.kill();
    await server.exited;
  }
}

using db = new DatabaseSync(join(folder, "check.db"));
db.exec("CREATE TABLE log_entries AS SELECT 1");
await write(
  join(folder, "blocky-ui.yml"),
  `servers: {default: {url: "http://127.0.0.1:4000", logs: {source: default}}}
logSources: {default: {type: sqlite, target: check.db}}
`,
);

// On Windows a stopped server can hold its port a little longer, so each check gets its own.
await check("3001", {}, "logs.count", '"totalCount":1,');
await check(
  "3002",
  { BLOCKY_UI_CONFIG: "", DEMO_MODE: "true" },
  "servers.blockingStatus",
  '"enabled":true',
);
