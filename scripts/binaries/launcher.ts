/// <reference types="bun-types/bun" />

import { mkdirSync, mkdtempDisposableSync } from "node:fs";
import { constants, homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { Archive, embeddedFiles, spawn } from "bun";

function dataHome() {
  // biome-ignore lint/style/noProcessEnv: The operating system sets these.
  const { LOCALAPPDATA, XDG_DATA_HOME } = process.env;
  switch (process.platform) {
    case "win32":
      return LOCALAPPDATA || join(homedir(), "AppData", "Local");
    case "darwin":
      return join(homedir(), "Library", "Application Support");
    default:
      return XDG_DATA_HOME || join(homedir(), ".local", "share");
  }
}

async function print(output: Subprocess["stdout"], to: NodeJS.WriteStream) {
  if (output instanceof ReadableStream) {
    for await (const chunk of output) {
      to.write(chunk);
    }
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

  const root = resolve(dataHome(), "blocky-ui");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  using directory = mkdtempDisposableSync(join(root, "server-"));
  await new Archive(bundle).extract(directory.path);
  if (process.exitCode) {
    return;
  }

  // A detached process has no console on Windows, so the launcher prints its output there.
  const output = process.platform === "win32" ? "pipe" : "inherit";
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
      // Closing the terminal must not stop the server before it removes its files, or stop it at all under nohup.
      detached: true,
      env: {
        // biome-ignore lint/style/noProcessEnv: The child inherits the caller’s environment.
        ...process.env,
        BUN_BE_BUN: "1",
        BLOCKY_UI_INSTANCE: directory.path,
        BLOCKY_UI_CWD: process.cwd(),
      },
      stdout: output,
      stderr: output,
      ipc() {
        // Bun requires a callback to open the channel, even when we only need disconnects.
      },
    },
  );

  await Promise.all([
    print(server.stdout, process.stdout),
    print(server.stderr, process.stderr),
  ]);
  process.exitCode = await server.exited;
}

try {
  await launch();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
