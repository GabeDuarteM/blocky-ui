import type { Observation } from "./coverage.ts";

type Target = Record<"x" | "y", number> & { retry: boolean };

declare global {
  interface Document {
    dashboardFocus: () => { names: string[]; current: number; end: boolean };
    readDashboardControls?: () => {
      observations: Observation[];
      demoOffline: boolean;
      targets: Target[];
    };
  }
}

export function installInventory(root: Document = document) {
  const selector = [
    "button",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "summary",
    "a[href]",
    '[role="option"]',
    '[role="switch"]',
    '[role="combobox"]',
    '[role="button"]',
    '[role="checkbox"]',
    '[role="tab"]',
    '[contenteditable="true"]',
  ].join(",");
  let demoOffline = false;
  const seen = new Set<string>();
  const exercised = new Set<string>();
  const pending: Observation[] = [];

  function scopeOf(element: Element) {
    const field = element.closest("fieldset[aria-label]");
    const card = element.closest('[data-slot="card"]');
    return (
      field?.getAttribute("aria-label") ||
      card?.getAttribute("aria-label") ||
      card?.querySelector('[data-slot="card-title"]')?.textContent.trim() ||
      element
        .closest('[aria-label="Demo configuration"]')
        ?.getAttribute("aria-label") ||
      "Dashboard"
    );
  }

  const owners = new Map<string, string>();
  function remember(trigger: Element, id: string | null) {
    const owner =
      trigger.getAttribute("aria-label") ||
      trigger.getAttribute("placeholder") ||
      trigger.id;
    if (id && owner) {
      owners.set(id, owner);
    }
  }

  function option(element: Element, label: string) {
    let name = label;
    const list = element.closest('[role="listbox"]');
    const trigger =
      list?.id &&
      root.querySelector(`[aria-controls="${CSS.escape(list.id)}"]`);
    const group =
      element.closest("[cmdk-group]") ?? element.closest('[role="group"]');
    const heading = group
      ?.querySelector('[data-slot="combobox-label"],[cmdk-group-heading]')
      ?.textContent.trim();
    if (trigger && list) {
      remember(trigger, list.id);
    }
    if (group) {
      name = name.startsWith("Domains containing")
        ? "contains"
        : heading || "suggestion";
    }
    return `${owners.get(list?.id ?? "") ?? "Options"} / ${name}`;
  }

  function identify(element: Element) {
    let name =
      element.getAttribute("aria-label") ||
      element.getAttribute("placeholder") ||
      element.getAttribute("title") ||
      element.textContent.trim() ||
      element.id ||
      element.localName;
    if (element.getAttribute("role") === "option") {
      return option(element, name);
    }
    if (element.hasAttribute("aria-current")) {
      name = "Current page";
    } else if (name.startsWith("Go to page (")) {
      name = "Go to page";
    } else if (element.localName === "summary") {
      name = "Query details";
    } else if (element.closest('[aria-label="Query log entries"]')) {
      name = "Reason details";
    } else if (
      name.startsWith("Showing: ") &&
      !element.matches('[role="switch"]')
    ) {
      name = "Showing";
    } else if (element.id === "auto-refresh") {
      name = "Auto";
    } else if (element.id === "demo-server-count") {
      name = "Servers";
    }
    return `${scopeOf(element)} / ${name}`;
  }

  function record(element: Element, event: string) {
    if (element.id === "demo-service-blockyApi") {
      demoOffline = element.getAttribute("aria-checked") === "false";
    }
    const id = identify(element);
    const disabled = element.matches(':disabled,[aria-disabled="true"]');
    const states = [
      "aria-checked",
      "aria-pressed",
      "aria-expanded",
      "aria-selected",
    ]
      .filter((attribute) => element.hasAttribute(attribute))
      .map(
        (attribute) =>
          `${attribute.slice(5)}=${element.getAttribute(attribute)}`,
      );
    if (element.localName === "summary") {
      states.push(`open=${element.parentElement?.hasAttribute("open")}`);
    }
    const state = disabled ? "disabled" : states.join(" ") || "enabled";
    const key = `${id} | ${state}`;
    const token = `${key} | ${event}`;
    if (!seen.has(token)) {
      pending.push({ id, state, event });
      seen.add(token);
    }
    if (event !== "seen") {
      exercised.add(key);
    }
    return !(disabled || exercised.has(key));
  }

  function capture(event: Event) {
    const element =
      event.target instanceof Element && event.target.closest(selector);
    if (
      !element ||
      element.matches('[aria-hidden="true"], [id$="-hidden-input"]')
    ) {
      return;
    }
    if (event instanceof KeyboardEvent) {
      if (event.key === "Enter" || event.key === " ") {
        record(element, "keyboard");
      }
    } else {
      record(element, event.type);
    }
  }
  for (const event of ["pointerdown", "click", "input", "change", "keydown"]) {
    root.addEventListener(event, capture, true);
  }

  function visibleControls() {
    return Array.from(root.querySelectorAll(selector)).filter(
      (control) =>
        control.getClientRects().length &&
        !control.closest('[inert],[aria-hidden="true"]') &&
        control.getBoundingClientRect().width > 1,
    );
  }
  root.dashboardFocus = () => {
    const controls = visibleControls().filter(
      (control) => !control.matches(":disabled"),
    );
    const active = root.activeElement;
    return {
      names: controls.map(identify),
      current: active ? controls.indexOf(active) : -1,
      end: active === root.body,
    };
  };

  function scan(prioritize: boolean) {
    const targets: Target[] = [];
    for (const control of visibleControls()) {
      if (record(control, "seen") && prioritize) {
        const { left, top, width, height } = control.getBoundingClientRect();
        const x = left + width / 2;
        const y = top + height / 2;
        if (control.contains(root.elementFromPoint(x, y))) {
          targets.push({ x, y, retry: control.textContent.trim() === "Retry" });
        }
      }
    }
    return targets;
  }

  let scheduled = false;
  new MutationObserver((changes) => {
    for (const change of changes) {
      if (
        change.attributeName === "aria-controls" &&
        change.target instanceof Element
      ) {
        remember(change.target, change.oldValue);
        remember(change.target, change.target.getAttribute("aria-controls"));
      }
    }
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        scan(false);
      });
    }
  }).observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: [
      "disabled",
      "aria-controls",
      "aria-checked",
      "aria-pressed",
      "aria-expanded",
      "aria-selected",
      "open",
    ],
  });
  root.readDashboardControls = () => ({
    targets: scan(true),
    demoOffline,
    observations: pending.splice(0),
  });
  return root.readDashboardControls;
}
