import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { faults, nextFault } from "./server-fault.ts";

export interface Effect {
  server: string;
  path: string;
  body?: unknown;
  result: number | "http" | "timeout" | "response";
}

let fault: ReturnType<typeof nextFault> | undefined;
let held: PromiseWithResolvers<void> | undefined;
const effects: Effect[] = [];

createServer(async (request, response) => {
  const server = request.headers.host?.split(":")[0];
  const path = request.url ?? "/";
  if (server !== "primary" && server !== "secondary") {
    response.writeHead(400).end();
    return;
  }
  const action = fault?.(server, path);
  const target =
    action === "shorten" ? "/api/blocking/disable?duration=3s" : path;
  const body = await text(request);
  const operation = {
    server,
    path: target,
    body: body ? JSON.parse(body) : undefined,
  };
  if (action === "http" || action === "timeout" || action === "response") {
    effects.push({ ...operation, result: action });
    if (action === "http") {
      response.writeHead(503).end();
    } else if (action === "response") {
      response.writeHead(200, { "content-type": "application/json" }).end("{}");
    }
    return;
  }
  if (action === "hold") {
    held = Promise.withResolvers<void>();
    await held.promise;
  }
  const upstream = await fetch(`http://origin-${server}:4000${target}`, {
    method: request.method,
    body: body || undefined,
    headers: request.headers["content-type"]
      ? { "content-type": request.headers["content-type"] }
      : undefined,
  });
  const result = await upstream.bytes();
  if (
    request.method === "POST" ||
    target.startsWith("/api/blocking/disable") ||
    target === "/api/blocking/enable"
  ) {
    effects.push({ ...operation, result: upstream.status });
  }
  response
    .writeHead(upstream.status, {
      "content-type":
        upstream.headers.get("content-type") ?? "application/octet-stream",
    })
    .end(result);
}).listen(4000);

createServer(async (request, response) => {
  const path = request.url;
  if (path === "/health") {
    response.end("ready");
  } else if (path === "/effects") {
    response.end(JSON.stringify(effects));
  } else if (path === "/primary" || path === "/secondary") {
    const status = await fetch(
      `http://origin-${path.slice(1)}:4000/api/blocking/status`,
    );
    response.writeHead(status.status).end(await status.bytes());
  } else if (path === "/held") {
    response.end(JSON.stringify(Boolean(held)));
  } else if (request.method === "POST" && path === "/release" && held) {
    held.resolve();
    held = undefined;
    response.end();
  } else if (request.method === "POST" && path === "/reset") {
    const name = await text(request);
    const match = Object.entries(faults).find(([key]) => key === name);
    if (name && !match) {
      response.writeHead(400).end();
      return;
    }
    fault = match ? nextFault(match[1]) : undefined;
    effects.length = 0;
    response.end();
  } else {
    response.writeHead(404).end();
  }
}).listen(4001);
