export interface CollectedCell {
  value: string;
  quote: string;
}

export interface CollectedRow {
  tabId: number;
  url: string;
  title: string;
  cells: Record<string, CollectedCell>;
}

export interface CollectorSession {
  active: boolean;
  fields: string[];
  rows: CollectedRow[];
}

export const MISSING_CELL = "—";

export class TabCollectorController {
  private session: CollectorSession = { active: false, fields: [], rows: [] };
  private readings = new Map<string, number>();
  private visits = 0;
  private unfinished = new Set<string>();

  constructor(
    private readonly extractRow: (tabId: number, fields: string[]) => Promise<CollectedRow | null>,
    private readonly jumpToSource: (tabId: number, quote: string) => Promise<void>,
    private readonly onUpdate: (session: CollectorSession) => void,
  ) {}

  get snapshot(): CollectorSession {
    return this.session;
  }

  start(fields: string[]): void {
    const cleaned = fields.map((f) => f.trim()).filter(Boolean).slice(0, 6);
    this.readings = new Map();
    this.unfinished = new Set();
    this.session = { active: cleaned.length > 0, fields: cleaned, rows: [] };
    this.onUpdate(this.session);
  }

  stop(): void {
    this.readings = new Map();
    this.session = { ...this.session, active: false };
    this.onUpdate(this.session);
  }

  async onTabVisited(tabId: number, url: string, loading = false): Promise<boolean> {
    if (!this.session.active) return false;
    if (!/^https?:\/\//i.test(url)) return false;
    if (this.session.rows.some((row) => row.url === url) && !this.unfinished.has(url)) return false;

    // WHY: a page still loading is read once when shown and again when complete; only the last reading counts, and none after a stop or restart.
    const readings = this.readings, visit = ++this.visits;
    readings.set(url, visit);
    const row = await this.extractRow(tabId, this.session.fields);
    if (!row || this.readings !== readings || readings.get(url) !== visit) return false;
    const known = this.session.rows.findIndex((item) => item.url === row.url);
    if (known >= 0 && !this.unfinished.has(row.url)) return false;
    const before = this.session.rows[known]?.cells ?? {};
    // WHY: a second reading may fail or find less; what was already collected stays.
    const cells = Object.fromEntries(Object.entries(row.cells).map(([field, cell]) => [field, cell.value === MISSING_CELL ? before[field] ?? cell : cell]));
    const full = { ...row, cells };
    if (loading || Object.values(cells).some((cell) => cell.value === MISSING_CELL)) this.unfinished.add(row.url);
    else this.unfinished.delete(row.url);
    this.session = { ...this.session, rows: known >= 0 ? this.session.rows.map((item, i) => i === known ? full : item) : [...this.session.rows, full] };
    this.onUpdate(this.session);
    return true;
  }

  async inspectCell(row: CollectedRow, field: string): Promise<boolean> {
    const cell = row.cells[field];
    if (!cell?.quote) return false;
    await this.jumpToSource(row.tabId, cell.quote);
    return true;
  }
}
