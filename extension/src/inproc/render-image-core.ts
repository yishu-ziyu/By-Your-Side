export const DEFAULT_RENDER_WIDTH = 1080;
export const DEFAULT_RENDER_HEIGHT = 1350;
export const MIN_RENDER_DIM = 32;
export const MAX_RENDER_DIM = 2400;
export const MAX_OUTPUT_DIM = 3200;
export const MAX_OUTPUT_PIXELS = 8_000_000;
export const MAX_RENDER_SOURCE_CHARS = 256_000;

export const FORBIDDEN_ELEMENTS = new Set([
  "script", "iframe", "frame", "frameset", "object", "embed", "applet",
  "link", "meta", "base", "audio", "video", "source", "track", "portal",
  "noscript", "template",
]);

export const FORBIDDEN_ATTRS = new Set(["srcdoc", "formaction", "ping", "srcset"]);

export const URL_ATTRS = new Set(["href", "xlink:href", "src", "action", "poster", "data", "background"]);

const SAFE_DATA_IMAGE_URL = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const SAFE_FRAGMENT_URL = /^#[A-Za-z_][\w:.-]*$/;
const SAFE_XML_ATTR = /^(?:[A-Za-z_][A-Za-z0-9._-]*|xml:space|xml:lang|xlink:href|xmlns|xmlns:xlink)$/;

export function isSafeAssetUrl(raw: string): boolean {
  const trimmed = raw.trim();

  if (!trimmed) return false;

  return SAFE_FRAGMENT_URL.test(trimmed) || SAFE_DATA_IMAGE_URL.test(trimmed);
}

export function isSafeXmlAttrName(name: string): boolean {
  return SAFE_XML_ATTR.test(name);
}

export function sanitizeCssText(css: string): string {
  const withoutImports = css.replace(/@import\b[^;{}]*(?:;|$)/gi, "");
  const withoutExpressions = withoutImports.replace(/\bexpression\s*\([^)]*\)/gi, "none");

  return withoutExpressions.replace(/\burl\s*\(\s*(?:(['"])([\s\S]*?)\1|([^)\s'"]+))\s*\)/gi, (match, quote: string | undefined, quoted: string | undefined, bare: string | undefined) => {
    const raw = (quoted ?? bare ?? "").trim();

    if (isSafeAssetUrl(raw)) return quote ? `url(${quote}${raw}${quote})` : `url(${raw})`;

    return "none";
  });
}

export function isStandaloneSvg(markup: string): boolean {
  const stripped = markup
    .replace(/^\uFEFF/, "")
    .replace(/^\s*(?:<\?xml[\s\S]*?\?>\s*|<!DOCTYPE[^>]*>\s*|<!--[\s\S]*?-->\s*)*/i, "");

  return /^<svg(?:\s|>|\/)/i.test(stripped);
}

function positiveLength(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const match = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(raw);

  if (!match) return undefined;
  const value = Number(match[1]);

  return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

export function parseSvgIntrinsicSize(attrs: { width?: string | null; height?: string | null; viewBox?: string | null }): { width?: number; height?: number } {
  const width = positiveLength(attrs.width);
  const height = positiveLength(attrs.height);

  if (width && height) return { width, height };
  const parts = (attrs.viewBox ?? "").trim().split(/[\s,]+/).map(Number);

  if (parts.length === 4 && parts.every(Number.isFinite) && parts[2]! > 0 && parts[3]! > 0) {
    return { width: width ?? Math.round(parts[2]!), height: height ?? Math.round(parts[3]!) };
  }

  return { ...(width ? { width } : {}), ...(height ? { height } : {}) };
}

export interface ResolvedRenderSize {
  width: number;
  height: number;
  scale: number;
  outputWidth: number;
  outputHeight: number;
}

export function resolveRenderSize(input: { width?: number; height?: number; scale?: number; fallbackWidth?: number; fallbackHeight?: number }): ResolvedRenderSize {
  const rawWidth = input.width ?? input.fallbackWidth ?? DEFAULT_RENDER_WIDTH;
  const rawHeight = input.height ?? input.fallbackHeight ?? DEFAULT_RENDER_HEIGHT;
  const rawScale = input.scale ?? 1;

  if (!Number.isFinite(rawWidth) || !Number.isFinite(rawHeight)) {
    throw new Error("图片尺寸无效：width 和 height 必须是正整数。");
  }
  const width = Math.round(rawWidth);
  const height = Math.round(rawHeight);

  if (width < MIN_RENDER_DIM || width > MAX_RENDER_DIM || height < MIN_RENDER_DIM || height > MAX_RENDER_DIM) {
    throw new Error(`图片尺寸超出范围：宽高需在 ${MIN_RENDER_DIM}–${MAX_RENDER_DIM} 像素之间（当前 ${width}×${height}）。`);
  }

  if (!Number.isFinite(rawScale) || rawScale < 1 || rawScale > 2) {
    throw new Error(`缩放倍数 scale 需在 1–2 之间（当前 ${rawScale}）。`);
  }
  const outputWidth = Math.round(width * rawScale);
  const outputHeight = Math.round(height * rawScale);

  if (outputWidth > MAX_OUTPUT_DIM || outputHeight > MAX_OUTPUT_DIM || outputWidth * outputHeight > MAX_OUTPUT_PIXELS) {
    throw new Error(`输出像素过大（${outputWidth}×${outputHeight}），请调小宽高或将 scale 设为 1。`);
  }

  return { width, height, scale: rawScale, outputWidth, outputHeight };
}

export function buildForeignObjectSvg(xhtmlDocument: string, width: number, height: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject x="0" y="0" width="100%" height="100%">${xhtmlDocument}</foreignObject></svg>`;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";

  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }

  return btoa(binary);
}
