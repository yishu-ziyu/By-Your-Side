import type { VoiceTimingPoint } from '../../../shared/voice.js';

// WHY: The WebRTC data channel can be open while the mic or the return audio is silent.
// Track only the first exchange. Silence by itself is never a reason to end a call.
interface AudioSenderStats {
  getStats(): Promise<{forEach(fn:(row:{type:string;kind?:string;packetsSent?:number})=>void):void}>;
}

export class LiveFirstResponse {
  private signalFrames = 0;
  private lastSignal = 0;
  private detectedAt: number | undefined;
  private warned = false;
  private noSignal = false;
  private finished = false;
  private firstPackets: number | undefined;
  private sent = false;
  private nextSample = 0;
  private pending = false;

  constructor(private readonly opened: number, private readonly mark: (point: VoiceTimingPoint) => void,
    private readonly status: (message: string) => void) {
    mark('live_open');
  }

  observe(now: number, level: number, response: boolean, pc: AudioSenderStats): void {
    if (this.finished) return;
    if (response) { this.finished = true; this.mark('live_response'); return; }
    if (level > 0.003) {
      if (now - this.lastSignal > 300) this.signalFrames = 0;
      this.lastSignal = now;
      if (this.detectedAt === undefined && ++this.signalFrames >= 10) {
        this.detectedAt = now;
        this.mark('live_mic');
        this.status('麦克风有声音');
      }
    }
    if (this.detectedAt === undefined && !this.noSignal && now - this.opened >= 6000) {
      this.noSignal = true;
      this.mark('live_no_signal');
      this.status('请检查麦克风输入');
    }
    if (!this.sent && !this.warned && !this.pending && now >= this.nextSample) {
      this.pending = true;
      this.nextSample = now + 1000;
      void this.readPackets(pc).finally(() => {this.pending = false;});
    }
    if (this.detectedAt === undefined || this.warned) return;
    if (now - this.lastSignal < 8500 && now - this.detectedAt < 16000) return;
    this.warned = true;
    this.mark('live_unanswered');
    this.status(this.sent ? '已发出，尚未收到回复' : '未确认发出，请检查网络');
  }

  private async readPackets(pc: AudioSenderStats): Promise<void> {
    try {
      const report = await pc.getStats();
      if (this.finished) return;
      report.forEach(row => {
        if (row.type !== 'outbound-rtp' || row.kind !== 'audio' || typeof row.packetsSent !== 'number') return;
        const previous = this.firstPackets ?? row.packetsSent;
        if (this.detectedAt !== undefined && !this.sent && row.packetsSent > previous) {
          this.sent = true;
          this.mark('live_uplink');
        }
        this.firstPackets = row.packetsSent;
      });
    } catch { /* WHY: Stats are optional; don't treat missing measurements as a network error. */ }
  }
}
