import { readFileSync, realpathSync, writeFileSync } from "node:fs";

const {
  BLOCKY_UI_CWD,
  HOSTNAME,
  PORT,
  EXIT_CODE,
  INSTANCE_PATH,
  SHUTDOWN_SIGNAL,
} = process.env;

writeFileSync(INSTANCE_PATH ?? "", realpathSync(process.cwd()));
console.log(
  JSON.stringify({
    asset: readFileSync(".next/static/data", "hex"),
    host: HOSTNAME,
    port: PORT,
    launchedFrom: BLOCKY_UI_CWD,
  }),
);

process.exitCode = Number(EXIT_CODE);
if (SHUTDOWN_SIGNAL) {
  const deadline = setTimeout(() => {
    console.log("server still running");
    process.exit(126);
  }, 3000);
  if (SHUTDOWN_SIGNAL === "SIGINT" || SHUTDOWN_SIGNAL === "SIGTERM") {
    process.once(SHUTDOWN_SIGNAL, () => clearTimeout(deadline));
  }
  if (SHUTDOWN_SIGNAL !== "external") {
    process.kill(process.ppid, SHUTDOWN_SIGNAL);
  }
}
