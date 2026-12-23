import { readFile } from "node:fs/promises";
import { z } from "zod";

export async function readVersion() {
  const manifest = JSON.parse(await readFile("package.json", "utf8"));
  return z.object({ version: z.string() }).parse(manifest).version;
}
