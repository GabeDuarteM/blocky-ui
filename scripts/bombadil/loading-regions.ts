import type { createLoadingTracker } from "./loading.ts";
import type { Measurements } from "./report.ts";

declare global {
  interface Document {
    readLoading?: () => Measurements["loading"];
  }
}

export function installLoading(
  root: Document,
  selector: string,
  tracker: ReturnType<typeof createLoadingTracker<Element>>,
) {
  function name(region: Element) {
    if (region.matches('[data-slot="command"]')) {
      return "Chart filter";
    }
    if (region.matches('[data-slot="combobox-content"]')) {
      return "Query log filter";
    }
    return (
      region.getAttribute("aria-label") ||
      region.querySelector('[data-slot="card-title"]')?.textContent.trim() ||
      (region.matches('[data-slot="card"]')
        ? `Card ${Array.from(root.querySelectorAll('[data-slot="card"]')).indexOf(region) + 1}`
        : "Dashboard")
    );
  }

  let markers: NodeListOf<Element> | undefined;
  let scheduled = false;
  function schedule() {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(scan);
    }
  }

  function scan() {
    scheduled = false;
    markers ??= root.querySelectorAll(
      `:is(${selector}):not(:is(table,ul)[aria-busy="true"] *)`,
    );
    const visible = new Map<Element, string>();
    for (const marker of markers) {
      const region =
        marker.closest(
          '[data-slot="command"],[data-slot="combobox-content"],[data-slot="card"],[role="region"]',
        ) ?? marker;
      if (visible.has(region)) {
        continue;
      }
      const target = region.matches('[data-slot="combobox-content"]')
        ? region
        : marker;
      const rect = target.getBoundingClientRect();
      if (
        rect.width &&
        rect.height &&
        rect.right > 0 &&
        rect.bottom > 0 &&
        rect.left < innerWidth &&
        rect.top < innerHeight &&
        target.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
      ) {
        visible.set(region, name(region));
      }
    }
    tracker.observe(performance.now(), visible);
    if (markers.length) {
      schedule();
    }
  }

  new MutationObserver(() => {
    markers = undefined;
    schedule();
  }).observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["aria-busy", "data-slot", "id", "class"],
  });
  schedule();
  root.readLoading = () =>
    tracker
      .read(performance.now())
      .map((wait) => ({ ...wait, navigation: performance.timeOrigin }));
  return root.readLoading;
}
