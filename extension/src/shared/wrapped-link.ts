export function wrappedLinkPoint(el: Element): [number, number] | undefined {
  if (el.localName !== "a" || !el.hasAttribute("href") || el.ownerDocument !== document || window !== window.top) return;
  const box = el.getBoundingClientRect();
  const x = Math.round(box.left + box.width / 2), y = Math.round(box.top + box.height / 2);
  const top = document.elementFromPoint(x, y);
  if (!top || top === el || !top.contains(el)) return;
  const pieces = Array.from(el.getClientRects()).filter(r => r.width > 0 && r.height > 0);
  if (pieces.length < 2 || pieces.some(r => x >= r.left && x < r.right && y >= r.top && y < r.bottom)) return;
  let largest = 0, point: [number, number] | undefined;
  for (const r of pieces) {
    const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right);
    const upper = Math.max(0, r.top), lower = Math.min(innerHeight, r.bottom);
    const px = Math.round((left + right) / 2), py = Math.round((upper + lower) / 2);
    const area = (right - left) * (lower - upper);
    if (px < left || px >= right || py < upper || py >= lower || area <= largest) continue;
    largest = area;
    point = [px, py];
  }

  if (!point) return;
  const hit = document.elementFromPoint(...point);
  if (hit?.closest('a,button,input,select,textarea,[contenteditable=true],[role=button],[role=link]') === el) return point;
}
