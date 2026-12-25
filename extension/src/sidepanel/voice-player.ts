export class VoicePlayer {
  private turn = 0;
  private nextTime = 0;
  private generation = 0;
  private sources = new Set<{ node: AudioBufferSourceNode; responseId: string }>();
  private ended = new Set<string>();
  constructor(private readonly context: AudioContext, private readonly drained: (responseId: string) => void, private readonly output: AudioNode = context.destination) {}
  begin(turn: number): void { this.stop(); this.turn = turn; }
  follow(turn: number): void { this.turn=turn; }
  enqueue(event: { turn: number; itemId: string; responseId: string; data: string }): void {
    if (event.turn !== this.turn) return;
    const bytes = Uint8Array.from(atob(event.data), x => x.charCodeAt(0));

    if (!bytes.length || bytes.length % 2) return;
    const samples = bytes.length / 2;
    const buffer = this.context.createBuffer(1, samples, 24000);
    const data = buffer.getChannelData(0); const view = new DataView(bytes.buffer);

    for (let i = 0; i < samples; i++) data[i] = view.getInt16(i * 2, true) / 32768;
    const node = this.context.createBufferSource(); node.buffer = buffer; node.connect(this.output);
    const start = Math.max(this.context.currentTime + 0.012, this.nextTime);
    const source = { node, responseId: event.responseId };
    const generation = this.generation;
    this.sources.add(source); this.nextTime = start + samples / 24000;
    node.onended = () => {
      if (generation !== this.generation) return;
      node.disconnect();
      this.sources.delete(source);
      this.checkDrained(source.responseId);
    };

    node.start(start);
  }
  get playing(): boolean { return this.sources.size > 0; }
  responseEnd(responseId: string): void { this.ended.add(responseId); this.checkDrained(responseId); }
  private checkDrained(id: string): void {
    if (this.ended.has(id) && ![...this.sources].some(s => s.responseId === id)) { this.ended.delete(id); this.drained(id); }
  }
  stop(): void {
    this.generation++;

    for (const { node } of this.sources) {
      try { node.stop(); } catch {}
      node.disconnect();
    }

    this.sources.clear(); this.ended.clear(); this.nextTime = this.context.currentTime;
  }
}
