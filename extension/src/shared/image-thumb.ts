const THUMB_MAX_EDGE = 144;
const THUMB_QUALITY = 0.72;
const THUMB_MAX_CHARS = 24_576;

export function base64ByteLength(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;

  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);

  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = "";

  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }

  return btoa(binary);
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  return new Blob([base64ToBytes(base64)], { type: mimeType });
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();

  return bytesToBase64(new Uint8Array(buffer));
}

function fitDimensions(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const longest = Math.max(w, h);

  if (longest <= maxEdge) return { width: w, height: h };
  const scale = maxEdge / longest;

  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

export async function readPngDimensions(blob: Blob): Promise<{ width: number; height: number } | null> {
  if (blob.size < 24) return null;
  try {
    const header = new DataView(await blob.slice(0, 24).arrayBuffer());
    if (header.getUint32(0, false) !== 0x89504e47 || header.getUint32(4, false) !== 0x0d0a1a0a) return null;
    const width = header.getUint32(16, false);
    const height = header.getUint32(20, false);

    return width > 0 && height > 0 ? { width, height } : null;
  } catch {
    return null;
  }
}

async function decodeScaledBitmap(blob: Blob, maxEdge: number): Promise<ImageBitmap> {
  const pngSize = await readPngDimensions(blob);
  const options: ImageBitmapOptions = pngSize
    ? (() => {
      const fitted = fitDimensions(pngSize.width, pngSize.height, maxEdge);

      return { resizeWidth: fitted.width, resizeHeight: fitted.height, resizeQuality: "medium" };
    })()
    : { resizeWidth: maxEdge, resizeQuality: "medium" };

  try {
    return await createImageBitmap(blob, options);
  } catch {
    return createImageBitmap(blob);
  }
}

async function encodeCanvas(canvas: OffscreenCanvas | HTMLCanvasElement): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    const webp = await canvas.convertToBlob({ type: "image/webp", quality: THUMB_QUALITY }).catch(() => null);
    if (webp && webp.size > 0) return webp;

    return canvas.convertToBlob({ type: "image/jpeg", quality: THUMB_QUALITY }).catch(() => null);
  }

  const htmlCanvas = canvas as HTMLCanvasElement;
  if (typeof htmlCanvas.toBlob !== "function") return null;

  const toBlob = (type: string) => new Promise<Blob | null>(resolve => htmlCanvas.toBlob(resolve, type, THUMB_QUALITY));
  const webp = await toBlob("image/webp");
  if (webp && webp.size > 0) return webp;

  return toBlob("image/jpeg");
}

// WHY: 折叠态 36px 卡片和消息微缩图只需要 144px 轻量 WebP；优先在 createImageBitmap 解码阶段直接缩放并在 finally 立即 close() bitmap，避免瞬时解码整张全分辨率 RGBA 位图。
export async function makeImageThumbnail(
  source: Blob | { base64: string; mimeType: string },
  maxEdge = THUMB_MAX_EDGE,
): Promise<string | undefined> {
  if (typeof createImageBitmap !== "function") return undefined;
  const blob = source instanceof Blob ? source : base64ToBlob(source.base64, source.mimeType);
  let bitmap: ImageBitmap | null = null;

  try {
    bitmap = await decodeScaledBitmap(blob, maxEdge);
    const { width, height } = fitDimensions(bitmap.width, bitmap.height, maxEdge);
    const canvas = typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(width, height)
      : typeof document !== "undefined" ? Object.assign(document.createElement("canvas"), { width, height }) : null;
    if (!canvas) return undefined;
    const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
    if (!ctx) return undefined;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const encoded = await encodeCanvas(canvas);
    if (!encoded || encoded.size === 0) return undefined;
    const dataUrl = `data:${encoded.type || "image/webp"};base64,${await blobToBase64(encoded)}`;

    return dataUrl.length <= THUMB_MAX_CHARS ? dataUrl : undefined;
  } catch {
    return undefined;
  } finally {
    bitmap?.close();
  }
}
