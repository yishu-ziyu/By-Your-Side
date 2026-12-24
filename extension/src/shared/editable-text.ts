export function replaceEditableText(element: HTMLElement, value: string): void {
  const document = element.ownerDocument;
  const selection = document.getSelection();

  if (!selection) throw new Error('富文本编辑器选区不可用，未填写');
  let host = element;
  while (host.parentElement?.isContentEditable) host = host.parentElement;
  host.focus();

  if (!element.isConnected) throw new Error('富文本编辑器已失效，未填写');
  const before = (element.innerText ?? '').replace(/\n$/, '');
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);

  if (value === '') {
    if (document.execCommand('delete', false) || (element.innerText ?? '').replace(/\n$/, '') === '') return;
  }

  const inserted = value !== '' && document.execCommand('insertText', false, value);
  const afterInsert = (element.isConnected ? element.innerText : host.innerText).replace(/\n$/, '');
  if (inserted && (afterInsert !== before || before === value)) return;

  if (typeof DataTransfer === 'function' && typeof ClipboardEvent === 'function') {
    const dt = new DataTransfer();
    dt.setData('text/plain', value);
    const box = document.createElement('div');
    for (const paragraph of value.split('\n\n')) {
      const p = document.createElement('p');
      paragraph.split('\n').forEach((line, idx) => {
        if (idx) p.append(document.createElement('br'));
        p.append(document.createTextNode(line));
      });
      box.append(p);
    }
    dt.setData('text/html', box.innerHTML);
    const target = element.isConnected ? element : host;
    const pasteEvt = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    target.dispatchEvent(pasteEvt);
    const afterPaste = (element.isConnected ? element.innerText : host.innerText).replace(/\n$/, '');
    if (afterPaste !== before || before === value || pasteEvt.defaultPrevented) return;
    const beforeEvt = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertFromPaste', dataTransfer: dt });
    target.dispatchEvent(beforeEvt);
    const afterBeforeInput = (element.isConnected ? element.innerText : host.innerText).replace(/\n$/, '');
    if (afterBeforeInput !== before || beforeEvt.defaultPrevented) return;
  }

  if (!inserted) {
    throw new Error('富文本编辑器未确认完整文本插入；请先读回字段，不要自动重试');
  }
}

// WHY: a value written past a read-only field shows in the field but never reaches the site (date pickers keep their own state), so the page looks filled while the site has nothing.
export function lockedField(el: HTMLInputElement | HTMLTextAreaElement): string | null {
  if (el.readOnly) return "这个框是只读的：要点它，在弹出的日历或列表里选；直接写进去网站不会认。没有填写。";

  return el.matches(":disabled") ? "这个框现在不可用：先满足页面的条件（例如先选好前一项）。没有填写。" : null;
}
