function sameKind(a: Node, b: Node): boolean {
  return a.nodeType === b.nodeType && a.nodeName === b.nodeName;
}

function syncAttributes(to: Element, from: Element): void {
  for (const { name } of [...to.attributes]) if (!from.hasAttribute(name)) to.removeAttribute(name);
  for (const { name, value } of [...from.attributes]) if (to.getAttribute(name) !== value) to.setAttribute(name, value);
}

function patchNode(kept: ChildNode, node: ChildNode): ChildNode {
  if (!sameKind(kept, node)) return node;

  if (!(kept instanceof Element) || !(node instanceof Element)) {
    const before = kept.nodeValue ?? "";
    const after = node.nodeValue ?? "";

    // WHY: 整段改写会让落在这段文字里的选区归零；生成时多半只是往后接字。
    if (kept instanceof Text && after.startsWith(before)) { if (after !== before) kept.appendData(after.slice(before.length)); }
    else if (after !== before) kept.nodeValue = after;

    return kept;
  }

  // WHY: 图是后来画进去的，新内容里只有空画布；源码没变就留着已经画好的。
  const drawn = kept.getAttribute("data-diagram");
  if (drawn !== null || node.hasAttribute("data-diagram")) return drawn === node.getAttribute("data-diagram") ? kept : node;

  if (kept.isEqualNode(node)) return kept;
  syncAttributes(kept, node);
  patchChildren(kept, [...node.childNodes]);

  return kept;
}

// WHY: 横滑位置、键盘焦点和选区都跟着元素走，整块换掉就全丢了；生成途中一秒会更新十几次，所以能留的元素都留在原位，只改变化的部分。
export function patchNodes(kept: ChildNode[], next: ChildNode[]): ChildNode[] {
  return next.map((node, i) => (kept[i] ? patchNode(kept[i], node) : node));
}

export function patchChildren(parent: Element, next: ChildNode[]): void {
  const want = patchNodes([...parent.childNodes], next);
  want.forEach((node, i) => {
    const at = parent.childNodes[i] ?? null;
    if (at !== node) parent.insertBefore(node, at);
  });
  while (parent.childNodes.length > want.length) parent.lastChild!.remove();
}

export function unwrapAll(spans: Iterable<Element>): void {
  const parents = new Set<Node>();
  for (const span of spans) {
    if (span.parentNode) parents.add(span.parentNode);
    span.replaceWith(...span.childNodes);
  }
  for (const parent of parents) parent.normalize();
}
