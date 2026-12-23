import type { createLogo } from "./logo.ts";
import type { QueryKind } from "./squares.ts";

type Logo = NonNullable<Awaited<ReturnType<typeof createLogo>>>;

// Starting or stopping an animation is the expensive part, so queries go out in groups that start and stop together.
const perGroup = 10;
const gap = 110;
const flightTime = 1600;
const burstTime = 560;
const groupTime = perGroup * gap + flightTime + burstTime;

const colors = {
  allowed: "text-allowed",
  cached: "text-cached",
  blocked: "text-blocked",
} satisfies Record<QueryKind, string>;

const pickKind = (): QueryKind => {
  const roll = Math.random();
  if (roll < 0.17) {
    return "blocked";
  }
  return roll < 0.6 ? "cached" : "allowed";
};

interface Flight {
  className: string;
  start: number;
  end: number;
  from: string;
  to: string;
  endOpacity: number;
}

const animateFlight = (group: HTMLElement, flight: Flight) => {
  const element = document.createElement("b");
  element.className = `absolute opacity-0 ${flight.className}`;
  group.append(element);
  const [start, end] = [flight.start / groupTime, flight.end / groupTime];
  element.animate(
    [
      { transform: flight.from, opacity: 0 },
      { transform: flight.from, opacity: 0, offset: start },
      { transform: flight.from, opacity: 1, offset: start },
      { transform: flight.to, opacity: flight.endOpacity, offset: end },
      { transform: flight.to, opacity: 0, offset: end },
      { transform: flight.to, opacity: 0 },
    ],
    groupTime,
  );
};

export const sendQueries = (
  field: HTMLElement,
  logo: Logo,
  reducedMotion: MediaQueryList,
  signal: AbortSignal,
) => {
  const send = (group: HTMLElement, start: number) => {
    const target = logo.pickTarget();
    if (!target) {
      return;
    }
    const kind = pickKind();
    const fieldTop = field.getBoundingClientRect().top + scrollY;
    const angle = Math.random() * Math.PI * 2;
    const distance = Math.hypot(innerWidth, innerHeight) * 0.6;
    const at = (remaining: number) =>
      `translate(${target.x + Math.cos(angle) * distance * remaining}px, ${target.y - fieldTop + Math.sin(angle) * distance * remaining}px)`;
    const reached = kind === "blocked" ? 0.62 : 1;
    const end = start + flightTime * reached;
    const to = at(1 - reached);
    animateFlight(group, {
      className: `top-0 left-0 size-2.25 bg-current ${colors[kind]}`,
      start,
      end,
      from: at(1),
      to,
      endOpacity: 1,
    });
    if (kind === "blocked") {
      animateFlight(group, {
        className: `-top-3.25 -left-3.25 size-9 border-3 border-current ${colors.blocked}`,
        start: end,
        end: end + burstTime,
        from: `${to} scale(0.25)`,
        to: `${to} scale(1)`,
        endOpacity: 0,
      });
    } else {
      setTimeout(logo.light, end, target.square, kind);
    }
  };

  const sendGroup = () => {
    if (document.hidden || reducedMotion.matches || logo.isLeaving()) {
      return;
    }
    const group = document.createElement("div");
    for (let index = 0; index < perGroup; index += 1) {
      send(group, index * gap);
    }
    field.append(group);
    setTimeout(() => group.remove(), groupTime);
  };

  sendGroup();
  const timer = setInterval(sendGroup, perGroup * gap);
  signal.addEventListener("abort", () => clearInterval(timer));
  addEventListener(
    "scroll",
    () => field.classList.toggle("opacity-0", logo.isLeaving()),
    { passive: true, signal },
  );
};
