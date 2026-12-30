import { FILE_READ_MAX_BYTES } from "../../../../shared/protocol.js";

export class ZipError extends Error {}

interface ZipEntry {
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  encrypted: boolean;
}

const PART_BYTES_MAX = 200 * 1024 * 1024;
// WHY: Office XML packs to about a tenth of its size, so this is what the largest accepted attachment normally unpacks to.
const FILE_BYTES_MAX = 10 * FILE_READ_MAX_BYTES;
// WHY: 90,000 rows of 60 filled cells need about 11 million elements; the smallest element takes 4 bytes, so the byte limits alone would allow ten times more work.
const FILE_ELEMENTS_MAX = 16_000_000;
// WHY: unpacking hands over everything one input slice expands to at once, up to about a thousand times its size.
const INPUT_SLICE_BYTES = 16 * 1024;

export class ZipReader {
  readonly cut = new Set<string>();
  elementsLeft = FILE_ELEMENTS_MAX;
  readonly startedAt = performance.now();
  private bytesLeft = FILE_BYTES_MAX;
  private readonly entries = new Map<string, ZipEntry>();

  private constructor(private readonly bytes: Uint8Array) {}

  static open(bytes: Uint8Array): ZipReader {
    const zip = new ZipReader(bytes);
    zip.readDirectory();

    return zip;
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  // WHY: ends with null when a size limit left the rest of the part unread.
  async *textOf(name: string): AsyncGenerator<string | null> {
    const entry = this.entries.get(name);

    if (!entry) return;

    if (entry.encrypted) throw new ZipError("文件加了密码");
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    const at = entry.localOffset;

    if (at + 30 > this.bytes.length || view.getUint32(at, true) !== 0x04034b50) throw new ZipError("文件已损坏");
    const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
    const raw = sliced(this.bytes.subarray(start, start + entry.compressedSize));

    if (entry.method !== 0 && entry.method !== 8) throw new ZipError("文件用了不支持的压缩方式");
    const reader = (entry.method === 0 ? raw : raw.pipeThrough(new DecompressionStream("deflate-raw"))).getReader();
    const decoder = new TextDecoder("utf-8");
    let partLeft = PART_BYTES_MAX;

    try {
      for (;;) {
        const { done, value } = await reader.read();

        if (done) break;
        const kept = value.subarray(0, Math.min(partLeft, this.bytesLeft));
        partLeft -= kept.length;
        this.bytesLeft -= kept.length;
        yield decoder.decode(kept, { stream: true });

        if (kept.length < value.length) {
          this.cut.add(name);
          yield null;

          return;
        }
      }

      yield decoder.decode();
    } finally {
      void reader.cancel().catch(() => {});
    }
  }

  private readDirectory(): void {
    const { bytes } = this;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;

    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }

    if (end < 0) throw new ZipError("不是有效的 Office 文件");
    let count = view.getUint16(end + 10, true);
    let offset = view.getUint32(end + 16, true);

    if (count === 0xffff || offset === 0xffffffff) {
      const locator = end - 20;

      if (locator >= 0 && view.getUint32(locator, true) === 0x07064b50) {
        const record = Number(view.getBigUint64(locator + 8, true));

        if (view.getUint32(record, true) === 0x06064b50) {
          count = Number(view.getBigUint64(record + 32, true));
          offset = Number(view.getBigUint64(record + 48, true));
        }
      }
    }

    const utf8 = new TextDecoder("utf-8");

    for (let i = 0; i < count; i++) {
      if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) throw new ZipError("文件已损坏");
      const flags = view.getUint16(offset + 8, true);
      const nameLength = view.getUint16(offset + 28, true);
      const extraLength = view.getUint16(offset + 30, true);
      const commentLength = view.getUint16(offset + 32, true);
      const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
      let compressedSize = view.getUint32(offset + 20, true);
      let size = view.getUint32(offset + 24, true);
      let localOffset = view.getUint32(offset + 42, true);
      const extra = offset + 46 + nameLength;

      for (let p = extra; p + 4 <= extra + extraLength;) {
        const id = view.getUint16(p, true);
        const length = view.getUint16(p + 2, true);

        if (id === 0x0001) {
          let q = p + 4;

          if (size === 0xffffffff) { size = Number(view.getBigUint64(q, true)); q += 8; }

          if (compressedSize === 0xffffffff) { compressedSize = Number(view.getBigUint64(q, true)); q += 8; }

          if (localOffset === 0xffffffff) localOffset = Number(view.getBigUint64(q, true));
        }

        p += 4 + length;
      }

      const name = utf8.decode(nameBytes);
      this.entries.set(name, { method: view.getUint16(offset + 10, true), compressedSize, size, localOffset, encrypted: (flags & 1) === 1 });
      offset = extra + extraLength + commentLength;
    }
  }
}

function sliced(raw: Uint8Array): ReadableStream<Uint8Array<ArrayBuffer>> {
  let at = 0;

  return new ReadableStream({
    pull(controller) {
      if (at < raw.length) controller.enqueue(raw.slice(at, at += INPUT_SLICE_BYTES));
      else controller.close();
    },
  });
}
