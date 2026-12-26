export function dictationVisual(live: HTMLElement, canvas: HTMLCanvasElement) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const context = canvas.getContext("2d");
  const draft = document.createTextNode("");
  const settled = document.createTextNode("");
  const pending = document.createElement("span");
  pending.className = "dictation-interim";
  live.append(draft, settled, pending);
  let previous = "";
  let arrived = -Infinity;
  let destination = 0;
  let amplitude = 0;
  let lastFrame = 0;

  function reset(before: string) {
    draft.data = before;
    previous = "";
    settled.data = "";
    pending.replaceChildren();
    arrived = -Infinity;
    amplitude = lastFrame = 0;
    live.toggleAttribute("data-empty", !before);
    live.scrollTop = live.scrollHeight;
    context?.clearRect(0, 0, canvas.width, canvas.height);
  }

  function update(text: string, confirmed: number) {
    let common = 0;
    while (common < text.length && previous[common] === text[common]) common++;
    // WHY: A shared high surrogate alone isn't a complete character.
    if (common && /[\uD800-\uDBFF]/.test(text[common - 1]!)) common--;
    const stable = text.slice(0, confirmed);
    if (settled.data !== stable) settled.data = stable;
    if (pending.textContent !== text.slice(confirmed)) {
      const prefix = text.slice(confirmed, common);
      pending.replaceChildren(prefix);
      const fresh = text.slice(Math.max(confirmed, common));
      if (fresh) {
        const incoming = document.createElement("span");
        incoming.textContent = fresh;
        pending.append(incoming);
      }
    }
    previous = text;
    live.toggleAttribute("data-empty", !draft.data && !text);
    live.scrollTop = live.scrollHeight;
    if (common < text.length && !motion.matches) {
      const end = document.createRange();
      end.selectNodeContents(pending.textContent ? pending : settled);
      const rects = end.getClientRects();
      const tail = rects[rects.length - 1];
      if (!tail) return;
      destination = tail.right - canvas.getBoundingClientRect().left - Math.min(7, tail.width / 2);
      arrived = performance.now();
    }
  }

  function draw(now: number, readLevel: () => number) {
    if (!context) return;
    const reduced = motion.matches;
    const dt = now - lastFrame;
    if (dt < (reduced ? 100 : 1000 / 40)) return;
    lastFrame = now;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const dpr = devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
    if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
    const g = context;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.fillStyle = getComputedStyle(canvas).color;
    const target = Math.sqrt(Math.max(0, readLevel() - 0.02));
    amplitude += (target - amplitude) * (1 - Math.exp(-dt / (target > amplitude ? 55 : 180)));
    const time = reduced || amplitude < 0.01 ? 0 : now / 1000;
    const center = w / 2;
    const radius = Math.min(115, center - 66);
    if (radius < 4) return;
    const height = amplitude * 32;
    const dot = (x: number, y: number, r: number, opacity: number) => {
      g.globalAlpha = opacity;
      g.beginPath();
      g.arc(x, y, r, 0, 2 * Math.PI);
      g.fill();
    };
    for (let i = -Math.floor(radius / 4); i <= radius / 4; i++) {
      const x = i * 4 / radius;
      const envelope = Math.exp(-4 * x * x);
      const ripple = 0.9 + 0.13 * Math.sin(9 * x + time * 7) + 0.08 * Math.sin(17 * x - time * 5);
      const rows = height * envelope * ripple / 4;
      for (let j = 0; j <= rows; j++) {
        const light = (1 + Math.sin(i * 73 + j * 41 + time * 6) * Math.cos(j * 13 - i * 31 - time * 3)) / 2;
        const edge = Math.min(1, rows - j + (j === 0 ? 1 : 0.1));
        dot(center + i * 4, h - 3 - j * 4, 0.65 + light * 0.85,
          edge * (0.14 + envelope * (0.18 + amplitude * 0.6)) * (0.25 + light * 0.75));
      }
    }
    if (!reduced && now - arrived < 360) {
      for (let i = 0; i < 12; i++) {
        const t = (now - arrived - i * 9) / 255;
        if (t <= 0 || t >= 1) continue;
        const start = center + 19 * Math.sin(i * 17);
        const x = start + (destination - start) * t * (2 - t);
        const y = (h - 10 - height * 0.7) * (1 - t) + 6 + Math.sin(i * 5) * 4;
        dot(x, y, 0.8 + i % 3 * 0.22, 0.7 * Math.sin(Math.PI * t));
      }
    }
  }
  return { reset, update, draw };
}
