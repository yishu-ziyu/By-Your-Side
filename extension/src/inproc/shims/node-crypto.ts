export const randomUUID = () => crypto.randomUUID();

export const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));

const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

// WHY: reusing module-level schedule, padding, UTF-8 scratch, and hex tables eliminates per-block TypedArray iterator allocations and 120KB buffer copies on synchronous digest calls.
const W = new Int32Array(64);
const STATE = new Int32Array(8);
const TAIL = new Uint8Array(128);
const TAIL_VIEW = new DataView(TAIL.buffer);
const UTF8_SCRATCH = new Uint8Array(384 * 1024);
const EMPTY_BYTES = new Uint8Array(0);
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

function compressBlocks(buf: Uint8Array, limit: number, state: Int32Array, w: Int32Array, k: Int32Array): void {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let h0 = state[0]!, h1 = state[1]!, h2 = state[2]!, h3 = state[3]!;
  let h4 = state[4]!, h5 = state[5]!, h6 = state[6]!, h7 = state[7]!;

  for (let offset = 0; offset < limit; offset += 64) {
    w[0] = view.getInt32(offset); w[1] = view.getInt32(offset + 4); w[2] = view.getInt32(offset + 8); w[3] = view.getInt32(offset + 12);
    w[4] = view.getInt32(offset + 16); w[5] = view.getInt32(offset + 20); w[6] = view.getInt32(offset + 24); w[7] = view.getInt32(offset + 28);
    w[8] = view.getInt32(offset + 32); w[9] = view.getInt32(offset + 36); w[10] = view.getInt32(offset + 40); w[11] = view.getInt32(offset + 44);
    w[12] = view.getInt32(offset + 48); w[13] = view.getInt32(offset + 52); w[14] = view.getInt32(offset + 56); w[15] = view.getInt32(offset + 60);

    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]!, w2 = w[i - 2]!;
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (((w[i - 16]! + s0) | 0) + ((w[i - 7]! + s1) | 0)) | 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7, t = 0;
    for (let i = 0; i < 64; i += 8) {
      t = (((((h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7)))) | 0) + ((e & f) ^ (~e & g))) | 0) + ((k[i]! + w[i]!) | 0)) | 0;
      d = (d + t) | 0; h = (t + (((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (b & c) ^ (a & c))) | 0)) | 0;

      t = (((((g + (((d >>> 6) | (d << 26)) ^ ((d >>> 11) | (d << 21)) ^ ((d >>> 25) | (d << 7)))) | 0) + ((d & e) ^ (~d & f))) | 0) + ((k[i + 1]! + w[i + 1]!) | 0)) | 0;
      c = (c + t) | 0; g = (t + (((((h >>> 2) | (h << 30)) ^ ((h >>> 13) | (h << 19)) ^ ((h >>> 22) | (h << 10))) + ((h & a) ^ (a & b) ^ (h & b))) | 0)) | 0;

      t = (((((f + (((c >>> 6) | (c << 26)) ^ ((c >>> 11) | (c << 21)) ^ ((c >>> 25) | (c << 7)))) | 0) + ((c & d) ^ (~c & e))) | 0) + ((k[i + 2]! + w[i + 2]!) | 0)) | 0;
      b = (b + t) | 0; f = (t + (((((g >>> 2) | (g << 30)) ^ ((g >>> 13) | (g << 19)) ^ ((g >>> 22) | (g << 10))) + ((g & h) ^ (h & a) ^ (g & a))) | 0)) | 0;

      t = (((((e + (((b >>> 6) | (b << 26)) ^ ((b >>> 11) | (b << 21)) ^ ((b >>> 25) | (b << 7)))) | 0) + ((b & c) ^ (~b & d))) | 0) + ((k[i + 3]! + w[i + 3]!) | 0)) | 0;
      a = (a + t) | 0; e = (t + (((((f >>> 2) | (f << 30)) ^ ((f >>> 13) | (f << 19)) ^ ((f >>> 22) | (f << 10))) + ((f & g) ^ (g & h) ^ (f & h))) | 0)) | 0;

      t = (((((d + (((a >>> 6) | (a << 26)) ^ ((a >>> 11) | (a << 21)) ^ ((a >>> 25) | (a << 7)))) | 0) + ((a & b) ^ (~a & c))) | 0) + ((k[i + 4]! + w[i + 4]!) | 0)) | 0;
      h = (h + t) | 0; d = (t + (((((e >>> 2) | (e << 30)) ^ ((e >>> 13) | (e << 19)) ^ ((e >>> 22) | (e << 10))) + ((e & f) ^ (f & g) ^ (e & g))) | 0)) | 0;

      t = (((((c + (((h >>> 6) | (h << 26)) ^ ((h >>> 11) | (h << 21)) ^ ((h >>> 25) | (h << 7)))) | 0) + ((h & a) ^ (~h & b))) | 0) + ((k[i + 5]! + w[i + 5]!) | 0)) | 0;
      g = (g + t) | 0; c = (t + (((((d >>> 2) | (d << 30)) ^ ((d >>> 13) | (d << 19)) ^ ((d >>> 22) | (d << 10))) + ((d & e) ^ (e & f) ^ (d & f))) | 0)) | 0;

      t = (((((b + (((g >>> 6) | (g << 26)) ^ ((g >>> 11) | (g << 21)) ^ ((g >>> 25) | (g << 7)))) | 0) + ((g & h) ^ (~g & a))) | 0) + ((k[i + 6]! + w[i + 6]!) | 0)) | 0;
      f = (f + t) | 0; b = (t + (((((c >>> 2) | (c << 30)) ^ ((c >>> 13) | (c << 19)) ^ ((c >>> 22) | (c << 10))) + ((c & d) ^ (d & e) ^ (c & e))) | 0)) | 0;

      t = (((((a + (((f >>> 6) | (f << 26)) ^ ((f >>> 11) | (f << 21)) ^ ((f >>> 25) | (f << 7)))) | 0) + ((f & g) ^ (~f & h))) | 0) + ((k[i + 7]! + w[i + 7]!) | 0)) | 0;
      e = (e + t) | 0; a = (t + (((((b >>> 2) | (b << 30)) ^ ((b >>> 13) | (b << 19)) ^ ((b >>> 22) | (b << 10))) + ((b & c) ^ (c & d) ^ (b & d))) | 0)) | 0;
    }

    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }

  state[0] = h0; state[1] = h1; state[2] = h2; state[3] = h3;
  state[4] = h4; state[5] = h5; state[6] = h6; state[7] = h7;
}

function sha256Hex(bytes: Uint8Array, len = bytes.length): string {
  STATE[0] = 0x6a09e667 | 0; STATE[1] = 0xbb67ae85 | 0; STATE[2] = 0x3c6ef372 | 0; STATE[3] = 0xa54ff53a | 0;
  STATE[4] = 0x510e527f | 0; STATE[5] = 0x9b05688c | 0; STATE[6] = 0x1f83d9ab | 0; STATE[7] = 0x5be0cd19 | 0;

  const fullLimit = len & ~63;
  if (fullLimit > 0) compressBlocks(bytes, fullLimit, STATE, W, K);

  const rem = len - fullLimit;
  const tailLen = rem < 56 ? 64 : 128;
  TAIL.fill(0, 0, tailLen);
  if (rem > 0) TAIL.set(bytes.subarray(fullLimit, len), 0);
  TAIL[rem] = 0x80;
  TAIL_VIEW.setUint32(tailLen - 8, Math.floor(len / 0x20000000));
  TAIL_VIEW.setUint32(tailLen - 4, (len << 3) >>> 0);
  compressBlocks(TAIL, tailLen, STATE, W, K);

  const h0 = STATE[0]!, h1 = STATE[1]!, h2 = STATE[2]!, h3 = STATE[3]!;
  const h4 = STATE[4]!, h5 = STATE[5]!, h6 = STATE[6]!, h7 = STATE[7]!;
  return (
    HEX[(h0 >>> 24) & 0xff]! + HEX[(h0 >>> 16) & 0xff]! + HEX[(h0 >>> 8) & 0xff]! + HEX[h0 & 0xff]! +
    HEX[(h1 >>> 24) & 0xff]! + HEX[(h1 >>> 16) & 0xff]! + HEX[(h1 >>> 8) & 0xff]! + HEX[h1 & 0xff]! +
    HEX[(h2 >>> 24) & 0xff]! + HEX[(h2 >>> 16) & 0xff]! + HEX[(h2 >>> 8) & 0xff]! + HEX[h2 & 0xff]! +
    HEX[(h3 >>> 24) & 0xff]! + HEX[(h3 >>> 16) & 0xff]! + HEX[(h3 >>> 8) & 0xff]! + HEX[h3 & 0xff]! +
    HEX[(h4 >>> 24) & 0xff]! + HEX[(h4 >>> 16) & 0xff]! + HEX[(h4 >>> 8) & 0xff]! + HEX[h4 & 0xff]! +
    HEX[(h5 >>> 24) & 0xff]! + HEX[(h5 >>> 16) & 0xff]! + HEX[(h5 >>> 8) & 0xff]! + HEX[h5 & 0xff]! +
    HEX[(h6 >>> 24) & 0xff]! + HEX[(h6 >>> 16) & 0xff]! + HEX[(h6 >>> 8) & 0xff]! + HEX[h6 & 0xff]! +
    HEX[(h7 >>> 24) & 0xff]! + HEX[(h7 >>> 16) & 0xff]! + HEX[(h7 >>> 8) & 0xff]! + HEX[h7 & 0xff]!
  );
}

const encoder = new TextEncoder();

const isText = (data: string | Uint8Array): data is string => typeof data === "string";

class Sha256Hash {
  private readonly parts: Uint8Array[] = [];
  private singleText: string | null = null;

  update(data: string | Uint8Array): this {
    if (this.parts.length === 0 && this.singleText === null && isText(data)) {
      this.singleText = data;
      return this;
    }
    if (this.singleText !== null) {
      this.parts.push(encoder.encode(this.singleText));
      this.singleText = null;
    }
    this.parts.push(isText(data) ? encoder.encode(data) : data);

    return this;
  }

  digest(encoding: "hex"): string {
    if (encoding !== "hex") throw new Error(`扩展里的 createHash 只支持 hex 输出，收到 ${encoding}`);
    if (this.singleText !== null) {
      const text = this.singleText;
      if (text.length * 3 <= UTF8_SCRATCH.length) {
        const { written } = encoder.encodeInto(text, UTF8_SCRATCH);
        return sha256Hex(UTF8_SCRATCH, written);
      }
      return sha256Hex(encoder.encode(text));
    }
    if (this.parts.length === 0) return sha256Hex(EMPTY_BYTES);
    if (this.parts.length === 1) return sha256Hex(this.parts[0]!);
    let totalLen = 0;
    for (const part of this.parts) totalLen += part.length;
    const total = new Uint8Array(totalLen);
    let offset = 0;

    for (const part of this.parts) {
      total.set(part, offset);
      offset += part.length;
    }

    return sha256Hex(total);
  }
}

export function createHash(algorithm: string): Sha256Hash {
  if (algorithm !== "sha256") throw new Error(`扩展里的 createHash 只支持 sha256，收到 ${algorithm}`);

  return new Sha256Hash();
}
