export function createGooFilter(id: string, softness: number): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.style.position = 'absolute';
  svg.setAttribute('aria-hidden', 'true');
  const defs = document.createElementNS(ns, 'defs');
  const filter = document.createElementNS(ns, 'filter');
  filter.setAttribute('id', id);
  const blur = document.createElementNS(ns, 'feGaussianBlur');
  blur.setAttribute('in', 'SourceGraphic');
  blur.setAttribute('stdDeviation', String(softness));
  blur.setAttribute('result', 'b');
  const matrix = document.createElementNS(ns, 'feColorMatrix');
  matrix.setAttribute('in', 'b');
  matrix.setAttribute('mode', 'matrix');
  matrix.setAttribute('values', '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9');
  matrix.setAttribute('result', 'g');
  const comp = document.createElementNS(ns, 'feComposite');
  comp.setAttribute('in', 'SourceGraphic');
  comp.setAttribute('in2', 'g');
  comp.setAttribute('operator', 'atop');
  filter.append(blur, matrix, comp);
  defs.append(filter);
  svg.append(defs);
  return svg;
}
