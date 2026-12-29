export class PendingControlTimeout {
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly timeoutMs: number,
    private readonly onTimeout: () => void,
  ) {}

  arm(delayMs = this.timeoutMs): void {
    this.pause();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onTimeout();
    }, delayMs);
  }

  pause(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}
