import type { DemoServerCount } from "~/demo/config";
import { DEMO_SERVER_ID_HEADER, demoServers } from "~/demo/config";
import { env } from "~/env";
import type { Configuration } from "~/server/config/schema";
import { createLogCoordinator } from "~/server/logs/coordinator";
import { DemoLogProvider } from "~/server/logs/demo-provider";

function createDemoServers(
  count: DemoServerCount,
  visitor: string,
): Configuration {
  const servers = demoServers(count);

  return {
    demoMode: true,
    servers: Object.fromEntries(
      servers.map(({ id, name }) => [
        id,
        {
          name,
          url: env.BLOCKY_API_URL,
          headers: { [DEMO_SERVER_ID_HEADER]: `${visitor}/${id}` },
          logs: { source: id },
        },
      ]),
    ),
    logSources: Object.fromEntries(
      servers.map(({ id }) => [id, { type: "csv", target: "demo" }]),
    ),
  };
}

const coordinators = new Map<
  DemoServerCount,
  ReturnType<typeof createLogCoordinator>
>();

async function fetchFromMocks(request: Request) {
  const { mockBlockyApi } = await import("~/mocks/handlers");
  return mockBlockyApi(request);
}

export function getDemoScenario(count: DemoServerCount, visitor = "") {
  let logs = coordinators.get(count);

  if (!logs) {
    logs = createLogCoordinator(
      createDemoServers(count, ""),
      async () => new DemoLogProvider(),
    );
    coordinators.set(count, logs);
  }

  return {
    configuration: createDemoServers(count, visitor),
    fetch: fetchFromMocks,
    logs,
  };
}
