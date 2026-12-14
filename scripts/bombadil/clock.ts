import { DatabaseSync } from "node:sqlite";

const file = process.env.BOMBADIL_DATABASE ?? process.env.QUERY_LOG_TARGET;
if (!file) {
  throw new Error("Missing benchmark log database");
}
using database = new DatabaseSync(file, { readOnly: true });
const latest = database
  .prepare(
    "SELECT unixepoch(max(request_ts), 'subsec') AS seconds FROM log_entries",
  )
  .get()?.seconds;
if (typeof latest !== "number") {
  throw new Error("The benchmark needs timestamped Blocky query logs");
}

const snapshot = Math.round(latest * 1000);
Date.now = () => snapshot;
