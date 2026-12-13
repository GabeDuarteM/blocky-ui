const pageLabel = /^(?<page>\d+) \/ (?<total>\d+)$/u;
const grouping = /(?<=\d)[.,'’\s](?=\d{2,3}\b)/gu;

export function validPage(label: string) {
  const match = pageLabel.exec(label.replaceAll(grouping, ""))?.groups;
  return (
    match !== undefined &&
    Number(match.page) >= 1 &&
    Number(match.page) <= Number(match.total)
  );
}
