import type { StartedMySqlContainer } from "@testcontainers/mysql";
import { MySqlContainer } from "@testcontainers/mysql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { GenericContainer, Wait } from "testcontainers";
import type { TestProject } from "vitest/node";
import { ensureContainerRuntime } from "~/server/logs/__tests__/configure-container-runtime";

function databaseConnectionUrl(
  container: StartedMySqlContainer | StartedPostgreSqlContainer,
  protocol: "mysql" | "postgresql",
  password: string,
) {
  const url = new URL(`${protocol}://localhost`);
  url.hostname = container.getHost();
  url.port = String(container.getPort());
  url.username = encodeURIComponent(container.getUsername());
  url.password = encodeURIComponent(password);
  url.pathname = encodeURIComponent(container.getDatabase());
  return url.href;
}

export async function startMysql(password = "test") {
  await ensureContainerRuntime();

  const container = await new MySqlContainer("mysql:8.0")
    .withTmpFs({ "/var/lib/mysql": "rw" })
    .withDatabase("test_db")
    .withUserPassword(password)
    // Podman lists the image's X Protocol port even when it is not mapped.
    // Testcontainers waits for every listed port, so map this one as well.
    .withExposedPorts(33_060)
    .start();

  return {
    container,
    target: databaseConnectionUrl(container, "mysql", password),
  };
}

export async function startPostgres(password = "test") {
  await ensureContainerRuntime();

  const container = await new PostgreSqlContainer("postgres:16")
    .withTmpFs({ "/var/lib/postgresql/data": "rw" })
    .withDatabase("test_db")
    .withPassword(password)
    // Rootless Podman may not run the engine's scheduled health checks.
    // Wait for the temporary and final servers, and the final TCP listener.
    .withWaitStrategy(
      Wait.forAll([
        Wait.forLogMessage("database system is ready to accept connections", 2),
        Wait.forListeningPorts(),
      ]),
    )
    .start();

  return {
    container,
    target: databaseConnectionUrl(container, "postgresql", password),
  };
}

async function startVictoriaLogs() {
  await ensureContainerRuntime();

  const container = await new GenericContainer(
    "victoriametrics/victoria-logs:v1.48.0",
  )
    .withExposedPorts(9428)
    .withCommand(["-retentionPeriod=365d"])
    .withWaitStrategy(Wait.forHttp("/", 9428).forStatusCode(200))
    .start();

  const port = container.getMappedPort(9428);
  const url = `http://${container.getHost()}:${port}`;

  return { container, url };
}

export async function startOracleDatabases() {
  const started = [startMysql(), startPostgres(), startVictoriaLogs()] as const;
  const [mysql, postgres, victorialogs] = await Promise.all(started).catch(
    async (error: unknown) => {
      await Promise.allSettled(
        started.map(async (database) => (await database).container.stop()),
      );
      throw error;
    },
  );
  return {
    targets: {
      mysql: mysql.target,
      postgres: postgres.target,
      victorialogs: victorialogs.url,
    },
    async stop() {
      await Promise.all([
        mysql.container.stop(),
        postgres.container.stop(),
        victorialogs.container.stop(),
      ]);
    },
  };
}

declare module "vitest" {
  interface ProvidedContext {
    oracleDatabases?: Awaited<
      ReturnType<typeof startOracleDatabases>
    >["targets"];
  }
}

// Each oracle-gaps context runs its copies serially. Keep its databases alive between copies.
export default async function setup(project: TestProject) {
  const databases = await startOracleDatabases();
  project.provide("oracleDatabases", databases.targets);
  return databases.stop;
}
