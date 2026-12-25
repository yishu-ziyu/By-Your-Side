import { svgNode } from './display.js';

export function createGooFilter(id: string, softness: number): SVGSVGElement {
  const svg = svgNode('svg', { width: 0, height: 0, 'aria-hidden': 'true' });
  svg.style.position = 'absolute';
  const defs = svgNode('defs', {});
  const filter = svgNode('filter', { id });
  filter.append(
    svgNode('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: softness, result: 'b' }),
    svgNode('feColorMatrix', { in: 'b', mode: 'matrix', values: '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9', result: 'g' }),
    svgNode('feComposite', { in: 'SourceGraphic', in2: 'g', operator: 'atop' }),
  );
  defs.append(filter);
  svg.append(defs);
  return svg;
}
