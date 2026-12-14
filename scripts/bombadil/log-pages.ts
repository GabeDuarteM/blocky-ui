import { sizes } from "./matrix.ts";

function windows(count: number, size: number) {
  const duplicateReason = count ? "same page as first" : "empty result";
  const pages = Math.max(1, Math.ceil(count / size));
  return [
    { position: "first", page: 1 },
    { position: "middle", page: Math.ceil(pages / 2) },
    { position: "last", page: pages },
  ].map(({ position, page }) => {
    const start = (page - 1) * size;
    const duplicate = page === 1 && position !== "first";
    return {
      position,
      page,
      pages,
      start,
      end: Math.min(start + size, count),
      skip: duplicate ? duplicateReason : undefined,
    };
  });
}

export function logPages(
  count: number,
  exhaustive: boolean,
  initialSize = "10",
) {
  const order = initialSize === "10" ? sizes : sizes.toReversed();
  const pages = order.flatMap((size) =>
    windows(count, Number(size)).map((step) => ({
      ...step,
      size,
      baseline: size === "10" && step.position === "first",
      suffix: ` / ${size} rows / ${step.position}`,
    })),
  );
  return exhaustive ? pages : pages.filter((step) => step.baseline);
}
