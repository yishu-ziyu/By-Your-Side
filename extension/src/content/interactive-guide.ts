import type { GuideStepSpec } from "../../../shared/page-assist.js";
import { createGuideCanvas, GUIDE_CANVAS_STYLES, type GuideCanvas } from "./guide-canvas.js";

const GUIDE_HOST_ATTR = "data-sideagent-interactive-guide";

export class InteractiveGuideSession {
  private mount: {
    host: HTMLDivElement;
    overlay: { canvas: GuideCanvas; markEl: HTMLDivElement; labelEl: HTMLDivElement } | null;
  } | null = null;
  private steps: GuideStepSpec[] = [];
  private index = 0;
  private cleanupCurrent: (() => void) | null = null;

  start(steps: GuideStepSpec[]): boolean {
    this.stop();
    if (steps.length === 0) return false;

    const host = document.createElement("div");
    host.setAttribute(GUIDE_HOST_ATTR, "1");
    host.style.cssText = "position:fixed;inset:0;z-index:2147483645;pointer-events:none;";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = GUIDE_CANVAS_STYLES;
    const markEl = document.createElement("div");
    markEl.style.cssText = "position:fixed;inset:0;pointer-events:none;";
    const labelEl = document.createElement("div");
    labelEl.className = "guide-bubble";
    labelEl.style.cssText = "position:fixed;padding:8px 12px;border-radius:10px;background:var(--guide-ink);color:var(--guide-fg);border:1px solid var(--guide-border);box-shadow:var(--guide-shadow);font:13px/1.45 -apple-system,BlinkMacSystemFont,sans-serif;pointer-events:none;z-index:3;";
    shadow.append(style, markEl, labelEl);
    document.documentElement.append(host);

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.mount = { host, overlay: null };
    this.mount.overlay = { canvas: createGuideCanvas(shadow, reducedMotion), markEl, labelEl };
    this.steps = steps;
    this.index = 0;
    window.addEventListener("keydown", this.handleKeydown, true);
    return this.showCurrent();
  }

  stop(): void {
    this.cleanupCurrent?.();
    this.cleanupCurrent = null;
    window.removeEventListener("keydown", this.handleKeydown, true);
    this.mount?.overlay?.canvas.destroy();
    this.mount?.host.remove();
    this.mount = null;
    this.steps = [];
    this.index = 0;
  }

  get currentStepIndex(): number {
    return this.index;
  }

  private handleKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") this.stop();
  };

  private showCurrent(): boolean {
    this.cleanupCurrent?.();
    this.cleanupCurrent = null;

    const step = this.steps[this.index];
    const overlay = this.mount?.overlay;
    if (!step || !overlay) {
      this.stop();
      return false;
    }

    const target = document.querySelector(step.selector);
    if (!target) {
      this.stop();
      return false;
    }

    target.scrollIntoView({ block: "center", behavior: "instant" });
    const rect = target.getBoundingClientRect();
    overlay.labelEl.textContent = `${this.index + 1}/${this.steps.length} · ${step.instruction}`;
    overlay.canvas.showSpotlight({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
    overlay.canvas.renderGuideOverlay({
      markEl: overlay.markEl,
      labelEl: overlay.labelEl,
      targetFrame: { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
      targetEl: target,
      seed: this.index + 1,
      animate: true,
      warn: false,
      step: this.index + 1,
    });

    const eventName = step.advanceOn ?? "click";
    const onAdvance = () => {
      this.index += 1;
      window.setTimeout(() => {
        this.showCurrent();
      }, 60);
    };
    target.addEventListener(eventName, onAdvance, { once: true, capture: true });
    this.cleanupCurrent = () => target.removeEventListener(eventName, onAdvance, { capture: true });
    return true;
  }
}
