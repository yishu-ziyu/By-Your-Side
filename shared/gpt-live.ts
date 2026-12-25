import { utf8ByteLength } from "./bytes.js";

export const GPT_LIVE_CONTEXT_BYTES = 480;

export function clipUtf8(text: string, budget: number): string {
  let result = '';
  let used = 0;

  for (const character of text) {
    const size = utf8ByteLength(character);

    if (used + size > budget) break;
    result += character;
    used += size;
  }

  return result;
}
