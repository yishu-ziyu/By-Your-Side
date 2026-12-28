export type Film = { kind: "video"; duration: number; position: number; article: string };
export type Rental = { price: number; area: number; near: boolean; name: string };
export type Market = { kind: "homes"; items: Rental[] };
export type DataSeries = { name: string; unit: string; data: (number | null)[]; cells?: string[] };
export type Columns = {
  kind: "table";
  rows: string[];
  columns: DataSeries[];
  title?: string;
  axis?: "month" | "year" | "row";
  label?: string;
  list?: boolean;
  origins?: { url: string; tabId: number; title: string }[];
};
export interface DraftPage {
  sources: Source[];
  url: string;
  version: number;
}
export type DraftAction = { scope: Scope | null; source: number; version: number; reveal?: boolean; seek?: number; selecting?: boolean };
export type DraftMessage =
  | DraftPage
  | { version: number; source: number; selecting: false }
  | { start: number; end: number; column: number; version: number; source: number }
  | { position: number; source: number };
export type Source = Film | Market | Columns;
export type Clip = { kind: "video"; target: "film" | "still" | "article"; start: number; end: number };
export type Filter = { kind: "homes"; budget: number; area: number; metro: boolean };
export type Plot = { kind: "table"; first: number; last: number; column: number; bars: boolean };
export type Scope = Clip | Filter | Plot;
export const draftPort = "bys-draft-range";
export const inFilter = (r: Rental, f: Filter) => r.price <= f.budget && r.area >= f.area && (!f.metro || r.near);
export const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
export const tenth = (v: number) => Math.round(v * 10) / 10;
