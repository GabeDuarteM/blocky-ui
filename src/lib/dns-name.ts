const utf8 = new TextEncoder();

export function dnsNameError(query: string) {
  if (!query.trim()) {
    return "Enter a domain to query.";
  }
  if (query === ".") {
    return;
  }
  const name = query.endsWith(".") ? query.slice(0, -1) : query;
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
