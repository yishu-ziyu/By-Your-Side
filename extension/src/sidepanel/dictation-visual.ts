export function dictationVisual(live: HTMLElement, canvas: HTMLCanvasElement) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const context = canvas.getContext("2d");
  const draft = document.createTextNode("");
  const settled = document.createTextNode("");
  const pending = document.createElement("span");
  pending.className = "dictation-interim";
  live.append(draft, settled, pending);
  let previous = "";
  const flights: { at: number; x: number; y: number; glyph: string; font: string; peak: number }[] = [];
  let amplitude = 0;
  let lastFrame = 0;

  function reset(before: string) {
    draft.data = before;
    previous = "";
    settled.data = "";
    pending.replaceChildren();
    flights.length = 0;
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
    // WHY: Punctuation inserted in an earlier phrase must not make the entire line flicker.
    if (common < previous.length && text.length > common) {
      const rest = previous.slice(common).replace(/[\p{P}\s]/gu, "");
      let i = common;
      let j = 0;
      while (j < rest.length && i < text.length) {
        if (/[\p{P}\s]/u.test(text[i]!)) { i++; continue; }
        if (rest[j] !== text[i]) break;
        i++; j++;
      }
      if (j === rest.length) common = i;
    }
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
      const area = canvas.getBoundingClientRect();
      const style = getComputedStyle(live);
      const glyph = Array.from(text).at(-1)!;
      const x = tail.right - area.left - Math.min(parseFloat(style.fontSize) / 2, tail.width / 2);
      const y = (tail.top + tail.bottom) / 2 - area.top;
      if (y < 0 || y > area.height) return;
      flights.push({ at: performance.now(), x, y, glyph, font: style.font, peak: amplitude });
      if (flights.length > 3) flights.shift();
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
    const radius = Math.min(192, Math.max(115, w * 0.31), center - 66);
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
    while (flights.length && now - flights[0]!.at > 360) flights.shift();
    if (reduced) return;
    for (const flight of flights) {
      const age = now - flight.at;
      const rise = h - 5 - flight.peak * 22 - flight.y;
      for (let i = 0; i < 18; i++) {
        const t = (age - i * 6) / 250;
        if (t <= 0 || t >= 1) continue;
        const start = center + 22 * Math.sin(i * 17);
        const x = flight.x + (start - flight.x) * (1 - t) ** 1.6;
        const y = flight.y + rise * (1 - t) + Math.sin(i * 5) * (7 - t * 4);
        dot(x, y, 0.8 + i % 3 * 0.25, 0.8 * Math.sin(Math.PI * t));
      }
      const t = age / 225;
      if (t > 0 && t < 1 && /[\p{L}\p{N}]/u.test(flight.glyph)) {
        const x = flight.x + (center - flight.x) * (1 - t) ** 2;
        const y = flight.y + rise * (1 - t) ** 1.3;
        g.save();
        g.translate(x, y);
        g.scale(0.5 + t * 0.5, 0.5 + t * 0.5);
        g.globalAlpha = 0.78 * Math.sin(Math.PI * t);
        g.font = flight.font;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(flight.glyph, 0, 0);
        g.restore();
      }
    }
  }
  return { reset, update, draw };
}
