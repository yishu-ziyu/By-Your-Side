const MAX_BYTES = 32_768;
const MAX_CACHE = 128;
const PROBE_URL = "https://favicon-default-probe.invalid/";

const cache = new Map<string, string>();
let defaultGlobe: Promise<Uint8Array | null> | null = null;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;

  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;

  return true;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";

  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));

  return btoa(binary);
}

async function fetchFaviconBytes(pageUrl: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  if (typeof chrome === "undefined" || typeof chrome.runtime?.getURL !== "function") return null;

  try {
    const res = await fetch(`${chrome.runtime.getURL("/_favicon/")}?pageUrl=${encodeURIComponent(pageUrl)}&size=32`);

    if (!res.ok) return null;
    const mime = (res.headers.get("content-type") ?? "image/png").split(";")[0]!.trim();

    if (!mime.startsWith("image/")) return null;
    const buf = await res.arrayBuffer();

    if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES) return null;

    return { bytes: new Uint8Array(buf), mime };
  } catch {
    return null;
  }
}

function getDefaultGlobe(): Promise<Uint8Array | null> {
  defaultGlobe ??= fetchFaviconBytes(PROBE_URL).then(res => res?.bytes ?? null);

  return defaultGlobe;
}

function remember(key: string, dataUrl: string): void {
  if (cache.size >= MAX_CACHE) {
    const first = cache.keys().next().value;

    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, dataUrl);
}

async function readLocalLogo(pageUrl: string): Promise<string | null> {
  const hit = cache.get(pageUrl);

  if (hit) return hit;
  const [fetched, fallback] = await Promise.all([fetchFaviconBytes(pageUrl), getDefaultGlobe()]);

  if (!fetched) return null;
  if (fallback && sameBytes(fetched.bytes, fallback)) return null;
  const dataUrl = `data:${fetched.mime};base64,${bytesToBase64(fetched.bytes)}`;
  remember(pageUrl, dataUrl);

  return dataUrl;
}

export function cachedFaviconDataUrl(url: string, favIconUrl?: string): string | null {
  if (favIconUrl && /^data:image\/[a-z0-9.+-]+(?:;charset=[^;,]+)?(?:;base64)?,/i.test(favIconUrl) && favIconUrl.length <= MAX_BYTES * 2) return favIconUrl;
  const exact = cache.get(url);

  if (exact) return exact;

  try {
    return cache.get(`${new URL(url).origin}/`) ?? null;
  } catch {
    return null;
  }
}

export async function resolveRealFaviconDataUrl(url: string, favIconUrl?: string): Promise<string | null> {
  const known = cachedFaviconDataUrl(url, favIconUrl);

  if (known) return known;
  const exact = await readLocalLogo(url);

  if (exact) return exact;

  try {
    const root = `${new URL(url).origin}/`;

    if (root !== url) return await readLocalLogo(root);
  } catch { }

  return null;
}
