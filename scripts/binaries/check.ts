/// <reference types="bun-types/bun" />

// Checks a release executable on the system it was built for. FreeBSD and Alpine
// have no Node.js or Bun there, so the executable runs this file with its own Bun:
// BUN_BE_BUN=1 ./blocky-ui-linux-x64 scripts/binaries/check.ts

import { DatabaseSync } from "node:sqlite";
import { sleep, spawn, write } from "bun";

const base = "http://127.0.0.1:3001";
const stylesheet = /\/_next\/static\/[^"]+\.css/u;

async function waitForPage(server: ReturnType<typeof spawn>) {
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
  settings: Record<string, string>,
  procedure: string,
  expected: string,
) {
  const server = spawn([process.execPath], {
    env: {
      // biome-ignore lint/style/noProcessEnv: The executable inherits the system environment.
      ...process.env,
      BUN_BE_BUN: undefined,
      // Bun turns WebAssembly SIMD off on CPUs without AVX, which many routers and older PCs lack.
      BUN_JSC_useWasmSIMD: "false",
      HOSTNAME: "127.0.0.1",
      PORT: "3001",
      ...settings,
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  try {
    const page = await waitForPage(server);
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

using db = new DatabaseSync("check.db");
db.exec("CREATE TABLE IF NOT EXISTS log_entries AS SELECT 1");
await write(
  "check.yml",
  `servers: {default: {url: "http://127.0.0.1:4000", logs: {source: default}}}
logSources: {default: {type: sqlite, target: check.db}}
`,
);

await check({ BLOCKY_UI_CONFIG: "check.yml" }, "logs.count", '"totalCount":1,');
await check({ DEMO_MODE: "true" }, "servers.blockingStatus", '"enabled":true');
