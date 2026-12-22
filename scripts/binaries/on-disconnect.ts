/// <reference types="bun-types/shell" />

import { realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import { $ } from "bun";

const directory = realpathSync(process.cwd());
// biome-ignore lint/style/noProcessEnv: This preload must validate the cleanup directory before the app loads.
const instance = process.env.BLOCKY_UI_INSTANCE;
if (
  !(instance && basename(directory).startsWith("server-")) ||
  realpathSync(instance) !== directory
) {
  throw new Error("Invalid BlockyUI instance directory");
}

async function shutdown() {
  try {
    process.chdir(dirname(directory));
    await $`rm -rf ${directory}`.nothrow();
  } finally {
    process.exit(0);
  }
}

if (!process.connected) {
  await shutdown();
}
process.once("disconnect", shutdown);
process.channel?.unref();
