const utf8 = new TextEncoder();
const unicodeEscapeSuffix = /(?<=\P{ASCII})\\+\.?$/u;
const escapedFinalDot = /\\\.?$/u;

export function blockyQueryName(query: string) {
  // miekg/dns v1.1.73 counts UTF-8 bytes when checking whether the final dot is escaped.
  return query.replace(unicodeEscapeSuffix, (suffix) =>
    suffix.replaceAll("\\\\", "\\092").replace(escapedFinalDot, "\\046"),
  );
}

export function dnsNameError(query: string) {
  if (!query.trim()) {
    return "Enter a domain to query.";
  }
  if (query === ".") {
    return;
  }
  // Blocky's DNS encoder counts \DDD, \. and \\ as one byte of label data.
  const shape = query.replace(
    /\\(?:\d{3}|[.\\]|(?<literal>.))/gsu,
    (_, literal: string | undefined) => literal ?? "x",
  );
  const name = shape.endsWith(".") ? shape.slice(0, -1) : shape;
  // On the wire, dots become length bytes, plus one for the first label and one for the root.
  if (utf8.encode(name).length > 253) {
    return "Use at most 253 bytes, excluding the final dot.";
  }
  for (const label of name.split(".")) {
    if (!label) {
      return "Enter a domain without leading or repeated dots.";
    }
    if (utf8.encode(label).length > 63) {
      return "Use at most 63 bytes in each part of the name between dots.";
    }
  }
}
