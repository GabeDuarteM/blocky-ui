import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { queries } from "./fixture.js";
import type { Provider } from "./providers";
import { setupProvider } from "./providers";

export const passes = [
  "scale",
  "scale-mobile",
  "sources",
  "desktop",
  "mobile",
  "focused",
  "statistics",
  "demo",
] as const;
export type Pass = (typeof passes)[number];

export function scale(pass: Pass) {
  return pass === "scale" || pass === "scale-mobile";
}

export function storedLogs(pass: Pass) {
  return (
    scale(pass) || pass === "sources" || pass === "desktop" || pass === "mobile"
  );
}

const runtime =
  process.env.CONTAINER_RUNTIME ??
  (spawnSync("docker", ["info"]).status === 0 ? "docker" : "podman");

function container(...args: string[]) {
  return execFileSync(runtime, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

function request(...args: string[]) {
  execFileSync("curl", ["-fsS", "--noproxy", "*", "--max-time", "5", ...args], {
    stdio: ["ignore", "ignore", "inherit"],
  });
}

function waitFor(url: string) {
  request("--retry", "30", "--retry-all-errors", "--retry-delay", "1", url);
}

export function buildImage(traces: string) {
  const imageFile = `${traces}/image`;
  execFileSync(
    runtime,
    [
      "build",
      "--iidfile",
      imageFile,
      "-t",
      "localhost/blocky-ui-bombadil",
      ".",
    ],
    { stdio: "inherit" },
  );
  return readFileSync(imageFile, "utf8").trim();
}
interface Environment {
  pass: Pass;
  database?: string;
  provider: Provider;
  image: string;
}
export async function withDashboard(
  { pass, provider, image, database }: Environment,
  exercise: (
    pass: Pass,
    url: string,
    proxy?: string,
  ) => Promise<number | undefined>,
  fail: (pass: Pass, detail: string) => void,
) {
  console.log(`Running Bombadil (${pass})`);
  const faults = pass === "desktop" || pass === "mobile";
  const multi = faults || pass === "sources";
  let proxy: string | undefined;
  using temp = mkdtempDisposableSync(resolve(tmpdir(), "bombadil-"));
  const network = `bombadil-${randomUUID()}`;
  const containers: string[] = [];

  function start(...args: string[]) {
    const id = container("run", "--detach", "--network", network, ...args);
    containers.unshift(id);
    return id;
  }

  function startBlocky(alias: string) {
    const id = start(
      "--network-alias",
      alias,
      "--user",
      "0:0",
      "-p",
      "127.0.0.1::4000",
      "-v",
      `${resolve("scripts/bombadil/blocky.yml")}:/config.yml:ro,z`,
      "-v",
      "/logs",
      "ghcr.io/0xerr0r/blocky:v0.35.0",
      "-c",
      "/config.yml",
    );
    const api = `http://${container("port", id, "4000/tcp")}`;
    waitFor(`${api}/api/blocking/status`);
    for (const query of queries) {
      request(
        "--json",
        JSON.stringify({ query, type: "A" }),
        `${api}/api/query`,
      );
    }
    return id;
  }

  const target = pass === "sources" ? "/history.db" : "/logs/query.db";
  function configureServers(config: string[]) {
    if (multi) {
      const secondary = startBlocky(faults ? "origin-secondary" : "secondary");
      if (faults) {
        const id = start(
          "--network-alias",
          "primary",
          "--network-alias",
          "secondary",
          "-p",
          "127.0.0.1::4001",
          "-v",
          `${resolve("scripts/bombadil")}:/bombadil:ro,z`,
          "node:26-alpine",
          "node",
          "/bombadil/proxy.ts",
        );
        proxy = `http://${container("port", id, "4001/tcp")}`;
        waitFor(`${proxy}/health`);
      }
      const servers = pass === "sources" ? "sources" : "servers";
      if (pass === "sources") {
        startBlocky("third");
        config.push("--volumes-from", `${secondary}:ro`);
      }
      config.push(
        "-v",
        `${resolve(`scripts/bombadil/${servers}.yml`)}:/blocky-ui.yml:ro,z`,
        "-e",
        "BLOCKY_UI_CONFIG=/blocky-ui.yml",
      );
    } else {
      config.push("-e", "BLOCKY_API_URL=http://primary:4000");
    }
  }
  async function configure() {
    const config: string[] = [];
    if (pass === "demo") {
      return ["-e", "DEMO_MODE=true"];
    }
    start(
      "--network-alias",
      "resolver",
      "-v",
      `${resolve("scripts/bombadil/Corefile")}:/Corefile:ro,z`,
      "coredns/coredns:1.12.1",
    );
    const primary = startBlocky(faults ? "origin-primary" : "primary");
    if (storedLogs(pass) && database) {
      if (scale(pass)) {
        config.push(
          ...(await setupProvider({
            provider,
            start,
            runtime,
            database,
            directory: temp.path,
          })),
        );
      } else {
        config.push(
          "--mount",
          `type=bind,source=${database},target=${target},readonly`,
          "-e",
          `QUERY_LOG_TARGET=${target}`,
        );
      }
      config.push(
        "-v",
        `${resolve("scripts/bombadil/clock.ts")}:/clock.ts:ro,z`,
        "-e",
        "NODE_OPTIONS=--import=file:///clock.ts",
      );
    } else if (pass !== "statistics") {
      config.push(
        "--volumes-from",
        `${primary}:ro`,
        "-e",
        "QUERY_LOG_TARGET=/logs/query.db",
      );
    }
    configureServers(config);
    if (pass === "focused") {
      config.push("-e", "QUERY_LOG_TYPE=sqlite");
    }
    return config;
  }
  container("network", "create", network);
  try {
    const config = await configure();
    const ui = start("-p", "127.0.0.1::3000", ...config, image);
    const url = `http://${container("port", ui, "3000/tcp")}`;
    waitFor(url);

    return await exercise(pass, url, proxy);
  } finally {
    const cleanup = containers.map((id) => ["rm", "-fv", id]);
    cleanup.push(["network", "rm", network]);
    for (const args of cleanup) {
      const result = spawnSync(runtime, args, {
        stdio: ["ignore", "ignore", "inherit"],
      });
      if (result.status !== 0) {
        fail(pass, `Cleanup failed: ${runtime} ${args.join(" ")}`);
        process.exitCode ||= 1;
      }
    }
  }
}
