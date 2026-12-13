export function matchingReasons(filter: string, labels: string[]) {
  return (
    filter === "All Reasons" ||
    labels.every((label) =>
      label === "special-use domain name"
        ? filter === "SPECIAL"
        : label.replaceAll(" ", "").toUpperCase() === filter,
    )
  );
}
