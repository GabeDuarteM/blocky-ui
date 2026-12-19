/// <reference types="bun-types/bun" />

import { mkdirSync, mkdtempDisposableSync } from "node:fs";
import { constants, homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { Archive, embeddedFiles, spawn, write } from "bun";

function dataHome() {
  switch (process.platform) {
    case "win32":
      return process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
    case "darwin":
      return join(homedir(), "Library", "Application Support");
    default:
      return process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  }
}

async function launch() {
  const [bundle] = embeddedFiles;
  if (!bundle) {
    throw new Error("Missing embedded BlockyUI application");
  }

  let server: Subprocess | undefined;
  function shutdown(signal: NodeJS.Signals) {
    if (server) {
      server.kill(signal);
    } else {
      process.exitCode = 128 + constants.signals[signal];
    }
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("SIGHUP", shutdown);

  const root = resolve(dataHome(), "blocky-ui");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  using directory = mkdtempDisposableSync(join(root, "server-"));
  const app = new Archive(bundle);
  for (const [name, file] of await app.files()) {
    // biome-ignore lint/performance/noAwaitInLoops: Opening the full dashboard at once can exceed the file descriptor limit.
    await write(join(directory.path, name), file);
    if (process.exitCode) {
      return;
    }
  }

  server = spawn(
    [
      process.execPath,
      "--no-install",
      "--no-env-file",
      "--preload",
      "./scripts/binaries/on-disconnect.ts",
      "server.js",
    ],
    {
      cwd: directory.path,
      // On Windows the child needs to outlive the launcher to finish cleanup.
      detached: process.platform === "win32",
      env: {
        ...process.env,
        BUN_BE_BUN: "1",
        BLOCKY_UI_INSTANCE: directory.path,
        BLOCKY_UI_CWD: process.cwd(),
        HOSTNAME: process.env.BLOCKY_UI_HOST || "127.0.0.1",
      },
      stdout: "inherit",
      stderr: "inherit",
      ipc() {
        // Bun requires a callback to open the channel, even when we only need disconnects.
      },
    },
  );

  process.exitCode = await server.exited;
}

await launch();
