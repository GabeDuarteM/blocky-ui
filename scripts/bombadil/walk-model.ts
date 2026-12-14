import type { Search } from "./matrix.ts";
import { filterCase } from "./matrix.ts";

export interface Selection {
  reason: string;
  type: string;
  mode: Search;
  page: number;
  scope: "All" | "Primary" | "Secondary";
}
export type Change =
  | { reason: string }
  | { type: string }
  | { mode: Search }
  | { page: number }
  | { scope: Selection["scope"] };
export type Reference = Record<string, { count: number; rows: string[][] }>;

export const initial: Selection = {
  reason: "All Reasons",
  type: "All Types",
  mode: "all",
  page: 1,
  scope: "All",
};
export const depth = 3;

export function choose(selection: Selection, change: Change): Selection {
  return { ...selection, page: 1, ...change };
}

export function expectedPage(reference: Reference, selection: Selection) {
  const { mode, reason, type, page, scope } = selection;
  const key = filterCase(mode, reason, type);
  const group = scope === "Secondary" ? { count: 0, rows: [] } : reference[key];
  if (!group) {
    throw new Error(`Missing filter sample for ${key}`);
  }
  const pages = Math.max(1, Math.ceil(group.count / 10));
  return {
    serverLabel: scope === "All" ? "Showing: All servers" : "Showing: 1 server",
    pages,
    rows: group.rows.slice((page - 1) * 10, page * 10),
  };
}
