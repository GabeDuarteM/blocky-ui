import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";
import { busySelector, errorSelector } from "./selectors.ts";

export const feedback = extract(({ document, console, errors }) => {
  const visible = (selector: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
      (node) => node.getClientRects().length,
    );
  const demo = document.querySelector('[aria-label="Demo configuration"]');
  const services = demo?.querySelector(
    '[aria-label="Demo services"], [aria-label="Expand demo configuration"]',
  )?.textContent;
  const toggle = document.querySelector("#demo-service-blockyApi");
  const offline = toggle
    ? toggle.getAttribute("aria-checked") === "false"
    : !!services &&
      (services.includes("2 services")
        ? !!document.querySelector('table[aria-label="Query logs"]') &&
          !!document
            .querySelector("main")
            ?.textContent.includes("Total Queries")
        : !(
            services.includes("Complete setup") ||
            services.includes("Blocky API")
          ));
  const controls = visible(
    'button,input,summary,[role="option"],[role="switch"],[role="combobox"]',
  )
    .map((node) => node.getAttribute("aria-label") || node.textContent.trim())
    .filter(Boolean);
  return {
    controls,
    busy:
      visible(`${busySelector},[aria-label*="total pages unavailable"]`)
        .length > 0,
    errors: [
      ...visible(errorSelector)
        .map((node) => node.textContent.trim())
        .filter(
          (text) => text && !(offline && text.startsWith("Unreachable: ")),
        ),
      ...errors.uncaughtExceptions.map((error) => error.text),
      ...console
        .filter(
          (entry) =>
            entry.level === "error" &&
            !(
              offline &&
              String(entry.args[0]).includes("%cservers.blockingStatus%c")
            ),
        )
        .map((entry) => JSON.stringify(entry.args)),
    ],
  };
});

export const noDashboardErrors = always(
  () => feedback.current.errors.length === 0,
);
