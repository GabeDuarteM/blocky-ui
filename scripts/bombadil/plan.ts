import {
  DEMO_SERVER_COUNTS,
  DEMO_SERVICES,
  demoServers,
} from "../../src/demo/config";
import type { Pass } from "./environment";
import { reasons, selectors, sizes, types } from "./matrix";

function group(scope: string, names: readonly string[]) {
  return names.map((name) => `${scope} / ${name}`);
}

const ranges = ["1h", "24h", "7d", "30d"];
const pages = ["Previous page", "Current page", "Go to page", "Next page"];

const query = group("Query Tool", [
  "Domain to query",
  "DNS record type",
  "Query",
]);
export const focusedControls = [
  ...query,
  "DNS record type / AAAA",
  ...group("Query Logs", [
    "Auto",
    "Refresh",
    "Filter query logs",
    "Clear filter",
  ]),
  "Filter query logs / Domains",
  ...group("Blocking Status", ["Disable", "Enable"]),
  ...group("Query log pagination", ["Previous page", "Next page"]),
];

export function plannedControls(pass: Pass) {
  const demo = pass === "demo";
  const mobile = pass === "mobile" || pass === "scale-mobile";
  const recovery = demo || pass === "desktop" || pass === "mobile";
  const multi = recovery || pass === "sources";
  const plan = [
    ...(recovery ? ["Dashboard / Retry"] : []),
    ...group("Blocking Status", [
      "5 minutes",
      "15 minutes",
      "30 minutes",
      "Disable",
      "Enable",
    ]),
    ...group("Operations", ["Reload Allow/Denylists", "Clear DNS Cache"]),
    ...query,
    ...group("DNS record type", types.slice(1)),
    ...group("Queries over time", ["Total", "Blocked"]),
    ...group("Top Domains", ["All", "Blocked"]),
  ];
  if (pass !== "statistics") {
    plan.push(
      ...group("Query Logs", [
        "Auto",
        "Refresh",
        "Filter query logs",
        "Clear filter",
        "Filter by reason",
        "Filter by record type",
        "Rows per page",
        ...(pass.startsWith("scale")
          ? ["Query details", "Reason details"]
          : [mobile ? "Query details" : "Reason details"]),
      ]),
      ...group("Filter query logs", ["Domains", "Clients", "contains"]),
      ...group("Filter by record type", types),
      ...group("Filter by reason", reasons),
      ...group("Rows per page", sizes),
      ...group("Query log pagination", pages),
      ...group("Queries over time", [
        "Filter chart",
        "Clear filter",
        "Cached",
        ...ranges,
      ]),
      "Dashboard / Search domains or clients...",
      "Dashboard / Clear filter",
      ...group("Search domains or clients...", ["Domains", "Clients"]),
      ...group("Top Lists", ["Top list rows per page", ...ranges]),
      ...group("Top list rows per page", ["5", "10", "25", "50"]),
      ...group("Top Clients", ["All", "Blocked"]),
      ...group("Top Domains pagination", pages),
    );
    if (pass !== "focused") {
      plan.push(...group("Top Clients pagination", pages));
    }
  }
  if (multi) {
    plan.push(
      "Dashboard / Showing",
      "Listed Domains / View listed domains by server",
      "Blocking Status / Choose Blocking targets",
      "Blocking Status / Enable on selected servers",
      "Operations / Choose Operation targets",
      "Query Tool / Choose Query targets",
    );
    const servers = demo
      ? demoServers(10).map((server) => server.name)
      : ["Primary", "Secondary"];
    if (pass === "sources") {
      servers.push("Third");
    }
    for (const selector of selectors) {
      plan.push(
        `Dashboard / Search ${selector}`,
        ...group(
          selector,
          servers.map((name) => `${selector}: ${name}`),
        ),
      );
    }
  }
  if (demo) {
    plan.push(
      ...group("Demo configuration", [
        "Expand demo configuration",
        "Demo services",
        "Minimize demo configuration",
      ]),
      "Dashboard / Servers",
      ...group(
        "demo-server-count",
        DEMO_SERVER_COUNTS.map((count) =>
          count === 1 ? "1 server" : `${count} servers`,
        ),
      ),
      ...group(
        "Enabled demo services",
        DEMO_SERVICES.map((service) => `${service.label} enabled`),
      ),
      "Top Lists / Top lists server",
      ...group(
        "Top lists server",
        demoServers(10).map((server) => server.name),
      ),
    );
  }
  return plan;
}
