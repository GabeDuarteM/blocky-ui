import type { Point, QueryKind } from "./squares.ts";
import { createSquares, gridFontSize, reach, size } from "./squares.ts";

const fadeFrameTime = 1000 / 15;

interface Elements {
  canvas: HTMLCanvasElement;
  title: HTMLElement;
  header: HTMLElement;
  brand: HTMLAnchorElement;
}

/**
 * Draws the page title as squares that the mouse pushes around and queries light up.
 * While the title scrolls away it shrinks into the header, where the normal logo takes over.
 */
export const createLogo = async (
  { canvas, title, header, brand }: Elements,
  reducedMotion: MediaQueryList,
  signal: AbortSignal,
) => {
  const brandText = brand.querySelector("span");
  const squares = await createSquares(canvas);
  if (!(brandText && squares) || signal.aborted) {
    return;
  }
  const root = document.documentElement;
  let pointer: Point | undefined;
  let hero = { left: 0, top: 0, unit: 0 };
  let dockAt = Number.POSITIVE_INFINITY;
  let docking: Animation | undefined;
  let frame = 0;
  let fade = 0;
  let pushed = false;

  const wake = () => {
    if (!(reducedMotion.matches || signal.aborted)) {
      frame ||= requestAnimationFrame(step);
    }
  };

  // The mouse gets every frame, and fading colours only 15 a second to save power.
  const step = (now: number) => {
    frame = 0;
    if (root.hasAttribute("data-logo-docked")) {
      return;
    }
    const wasPushed = pushed;
    pushed = (pushed || pointer !== undefined) && squares.push(now, pointer);
    const fading = squares.paint(now, pushed || wasPushed);
    if (pushed) {
      wake();
    } else if (fading) {
      fade ||= window.setTimeout(() => {
        fade = 0;
        wake();
      }, fadeFrameTime);
    }
  };

  const measureFirstSquare = (text: Element) => {
    const baseline = document.createElement("i");
    baseline.style.display = "inline-block";
    text.prepend(baseline);
    const { left, bottom } = baseline.getBoundingClientRect();
    baseline.remove();
    const unit =
      Number.parseFloat(getComputedStyle(text).fontSize) / gridFontSize;
    return {
      unit,
      left: left + squares.offset.column * unit,
      top: bottom + squares.offset.row * unit,
    };
  };

  const scrolled = () => {
    if (docking && !("ScrollTimeline" in window)) {
      docking.currentTime = Math.min(scrollY, dockAt);
    }
    root.toggleAttribute("data-logo-docked", scrollY >= dockAt);
    if (pointer) {
      wake();
    }
  };

  const layout = () => {
    const from = measureFirstSquare(title);
    const to = measureFirstSquare(brandText);
    const top = from.top + scrollY;
    hero = { left: from.left, top, unit: from.unit };
    dockAt = top + size.rows * from.unit - header.clientHeight;
    squares.resize(from.unit);

    const at = (left: number, y: number, unit: number) =>
      `translate(${left - reach * unit}px, ${y - reach * unit}px) scale(${unit / from.unit})`;
    const keyframes = {
      transform: [at(from.left, top, from.unit), at(to.left, to.top, to.unit)],
    };
    docking?.cancel();
    if ("ScrollTimeline" in window) {
      // The browser moves the logo by itself, so it keeps up even when scripts are busy.
      docking = canvas.animate(keyframes, {
        fill: "both",
        timeline: new ScrollTimeline({ source: root }),
        rangeStart: "0px",
        rangeEnd: `${dockAt}px`,
      });
    } else {
      docking = canvas.animate(keyframes, { fill: "both", duration: dockAt });
      docking.pause();
    }
    squares.paint(performance.now(), true);
    title.classList.add("motion-safe:text-transparent");
    scrolled();
  };

  const point = ({ clientX, clientY }: PointerEvent) => {
    pointer = { x: clientX, y: clientY };
    wake();
  };
  const leave = () => {
    pointer = undefined;
    wake();
  };
  addEventListener("pointermove", point, { passive: true, signal });
  addEventListener("pointercancel", leave, { signal });
  addEventListener(
    "pointerup",
    ({ pointerType }) => {
      if (pointerType === "touch") {
        leave();
      }
    },
    { signal },
  );
  root.addEventListener("pointerleave", leave, { signal });
  // Moving into the demo leaves the page without a pointerleave.
  for (const embed of document.querySelectorAll("iframe")) {
    embed.addEventListener("pointerenter", leave, { signal });
  }
  addEventListener("scroll", scrolled, { passive: true, signal });

  layout();
  const resized = new ResizeObserver(layout);
  resized.observe(document.body);
  const themed = new MutationObserver(() => {
    squares.updateColors();
    squares.paint(performance.now(), true);
  });
  themed.observe(root, { attributeFilter: ["data-theme"] });
  signal.addEventListener("abort", () => {
    resized.disconnect();
    themed.disconnect();
    clearTimeout(fade);
    cancelAnimationFrame(frame);
  });

  return {
    /** Picks a random square, with its place on the page while the logo is at the top. */
    pickTarget() {
      const square = squares.pick();
      return (
        square && {
          square,
          x: hero.left + square.column * hero.unit,
          y: hero.top + square.row * hero.unit,
        }
      );
    },
    light(square: { column: number; row: number }, kind: QueryKind) {
      squares.light(square, kind);
      if (!fade) {
        wake();
      }
    },
    isLeaving: () => scrollY > dockAt * 0.2,
  };
};
