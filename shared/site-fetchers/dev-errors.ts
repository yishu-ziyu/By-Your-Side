import { isRecord } from "../record.js";
import type { SiteFetchContext, SiteFetchResult, SiteFetcher } from "./types.js";

export interface ShadowErrorEntry {
  framework: string;
  hostTag: string;
  title?: string;
  message?: string;
  file?: string;
  codeFrame?: string;
  stack?: string;
  rawText?: string;
}

export interface ShadowErrorsProbe {
  overlays: ShadowErrorEntry[];
  pageExcerpt?: string;
}

function cleanField(value: unknown): string {
  return typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
}

function isLocalDevHost(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
}

function parseEntry(raw: unknown): ShadowErrorEntry | null {
  if (!isRecord(raw)) return null;
  const framework = cleanField(raw.framework) || "Dev Overlay";
  const hostTag = cleanField(raw.hostTag) || "shadow-root";
  const title = cleanField(raw.title) || undefined;
  const message = cleanField(raw.message) || undefined;
  const file = cleanField(raw.file) || undefined;
  const codeFrame = cleanField(raw.codeFrame) || undefined;
  const stack = cleanField(raw.stack) || undefined;
  const rawText = cleanField(raw.rawText) || undefined;
  if (!title && !message && !file && !codeFrame && !stack && !rawText) return null;
  return { framework, hostTag, title, message, file, codeFrame, stack, rawText };
}

function formatOverlay(entry: ShadowErrorEntry, index: number, total: number): string {
  const headingSuffix = total > 1 ? ` #${index + 1}` : "";
  const sections: string[] = [`# Dev Error Overlay (${entry.framework}${headingSuffix})`];
  if (entry.title) sections.push(`## ${entry.title}`);
  if (entry.message && entry.message !== entry.title) sections.push(entry.message);
  if (entry.file) sections.push(`File: ${entry.file}`);
  if (entry.codeFrame) sections.push(`\`\`\`\n${entry.codeFrame}\n\`\`\``);
  if (entry.stack) sections.push(`### Stack Trace\n\`\`\`\n${entry.stack}\n\`\`\``);

  const structuredLength =
    (entry.title?.length ?? 0) +
    (entry.message?.length ?? 0) +
    (entry.file?.length ?? 0) +
    (entry.codeFrame?.length ?? 0) +
    (entry.stack?.length ?? 0);
  const missingBody = (!entry.message && !entry.codeFrame && !entry.stack) || (!entry.stack && !entry.codeFrame && (entry.rawText?.length ?? 0) > structuredLength + 20);
  if (entry.rawText && missingBody) {
    sections.push(entry.rawText);
  }
  return sections.join("\n\n");
}

export const devErrorsFetcher: SiteFetcher = {
  id: "dev-errors",
  match(url: URL): boolean {
    return isLocalDevHost(url);
  },
  async fetch(ctx: SiteFetchContext): Promise<SiteFetchResult | null> {
    const probed = await ctx.readPageProbe<ShadowErrorsProbe>({ kind: "shadow-errors" });
    if (!isRecord(probed) || !Array.isArray(probed.overlays) || probed.overlays.length === 0) {
      return null;
    }

    const valid = probed.overlays.map(parseEntry).filter((entry): entry is ShadowErrorEntry => entry !== null);
    if (!valid.length) return null;

    const parts = valid.map((entry, idx) => formatOverlay(entry, idx, valid.length));
    const pageExcerpt = cleanField(probed.pageExcerpt);
    if (pageExcerpt) {
      parts.push(`## Underlying Page\n\n${pageExcerpt}`);
    }

    return {
      text: parts.join("\n\n"),
      title: ctx.title || `Dev Error (${valid[0]!.framework})`,
      fetcherId: "dev-errors",
    };
  },
};
