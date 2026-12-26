import { Check, ChevronDown, ChevronUp, ChevronsUpDown, Search, createElement } from 'lucide';

const GROUP_CAP = 4;
const ROLE_ORDER: Record<string, number> = { '主模型': 0, '快速': 1, '备用': 2 };

export function mountModelPicker(
  select: HTMLSelectElement,
  decorate: (value: string) => HTMLElement | SVGElement | null,
  groupIcon?: (group: HTMLOptGroupElement) => HTMLElement | SVGElement | null,
): void {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'model-picker-button sel';
  button.id = `${select.id}-picker`;
  button.setAttribute('aria-haspopup', 'listbox');
  const label = select.getAttribute('aria-label') ?? '模型';
  select.classList.add('picker-source');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  select.after(button);

  const pop = document.createElement('div');
  pop.className = 'model-picker-pop';
  pop.id = `${select.id}-options`;
  pop.popover = 'auto';
  button.setAttribute('aria-controls', pop.id);
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = '搜索模型或服务商';
  search.setAttribute('aria-label', `搜索${label}`);
  const head = document.createElement('div');
  head.className = 'model-picker-search';
  head.append(createElement(Search, { width: 14, height: 14, 'aria-hidden': 'true' }), search);
  const list = document.createElement('div');
  list.className = 'model-picker-list';
  list.role = 'listbox';
  list.setAttribute('aria-label', label);
  pop.append(head, list);
  (select.closest('dialog') ?? document.body).append(pop);
  let options: HTMLButtonElement[] = [];
  let active = 0;
  const expanded = new Set<string>();

  const place = () => {
    const rect = button.getBoundingClientRect();
    const width = Math.min(420, innerWidth - 24);
    const height = Math.min(360, innerHeight - 24);
    pop.style.width = `${width}px`;
    pop.style.maxHeight = `${height}px`;
    pop.style.left = `${Math.max(12, Math.min(rect.right - width, innerWidth - width - 12))}px`;
    const below = rect.bottom + height + 6 <= innerHeight;
    pop.style.top = `${below ? rect.bottom + 6 : Math.max(12, rect.top - height - 6)}px`;
    pop.style.transformOrigin = below ? 'top right' : 'bottom right';
  };
  const markActive = () => options.forEach((option, index) => {
    option.tabIndex = index === active ? 0 : -1;
    option.classList.toggle('is-active', index === active);
  });
  const groupOptions = (group: HTMLOptGroupElement) =>
    [...group.children].filter((child): child is HTMLOptionElement => child instanceof HTMLOptionElement && !child.disabled);
  const roleWeight = (group: HTMLOptGroupElement) =>
    Math.min(9, ...groupOptions(group).map((option) => ROLE_ORDER[option.dataset.role ?? ''] ?? 9));
  const priorityWeight = (group: HTMLOptGroupElement) => {
    const values = groupOptions(group).map((option) => Number(option.dataset.priority)).filter((n) => Number.isFinite(n));
    return values.length ? Math.min(...values) : 9;
  };
  const groupOrder = (a: HTMLOptGroupElement, b: HTMLOptGroupElement) => {
    const aSelected = groupOptions(a).some((o) => o.value === select.value) ? 0 : 1;
    const bSelected = groupOptions(b).some((o) => o.value === select.value) ? 0 : 1;
    if (aSelected !== bSelected) return aSelected - bSelected;
    const aPri = priorityWeight(a);
    const bPri = priorityWeight(b);
    if (aPri !== bPri) return aPri - bPri;
    return roleWeight(a) - roleWeight(b);
  };
  const focusMore = (groupLabel: string) => {
    const target = [...list.querySelectorAll<HTMLButtonElement>('.mp-more')].find((el) => el.dataset.group === groupLabel);
    if (!target) return;
    target.tabIndex = 0;
    target.focus();
  };
  const focusGroupOption = (groupLabel: string, index: number) => {
    const groupChoices = [...list.querySelectorAll<HTMLButtonElement>('.model-picker-option')].filter((el) => el.dataset.group === groupLabel);
    const target = groupChoices[Math.min(index, groupChoices.length - 1)];
    if (!target) return;
    target.tabIndex = 0;
    target.focus();
  };

  const optionButton = (option: HTMLOptionElement, groupLabel: string) => {
    const choice = document.createElement('button');
    choice.type = 'button';
    choice.role = 'option';
    choice.className = 'model-picker-option';
    choice.setAttribute('aria-selected', String(option.value === select.value));
    choice.dataset.value = option.value;
    choice.dataset.group = groupLabel;
    const main = document.createElement('span');
    main.className = 'mp-opt-main';
    const leading = decorate(option.value);
    if (leading) main.append(leading);
    main.append(Object.assign(document.createElement('span'), {
      className: 'mp-opt-name',
      textContent: option.dataset.shortLabel ?? option.text.split(' · ')[0],
    }));
    if (option.dataset.role) main.append(Object.assign(document.createElement('span'), { className: 'mp-tag', textContent: option.dataset.role }));
    if (option.dataset.hint) {
      const hint = Object.assign(document.createElement('span'), { className: 'mp-hint', textContent: option.dataset.hint });
      if (option.dataset.hintTone) hint.dataset.tone = option.dataset.hintTone;
      main.append(hint);
    }
    choice.append(main);
    if (option.value === select.value) choice.append(createElement(Check, { width: 14, height: 14, 'aria-hidden': 'true' }));
    choice.title = option.text;
    choice.addEventListener('click', () => {
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      update();
      pop.hidePopover();
      button.focus();
    });
    return choice;
  };

  const render = () => {
    list.replaceChildren();
    options = [];
    const query = search.value.trim().toLowerCase();
    const standalone = [...select.children].filter(
      (child): child is HTMLOptionElement => child instanceof HTMLOptionElement && !child.disabled && !(child.value === '' && select.id === 'main-model'),
    );
    for (const option of standalone) {
      if (query && !option.text.toLowerCase().includes(query)) continue;
      const choice = optionButton(option, '');
      list.append(choice);
      options.push(choice);
    }
    const groups = [...select.querySelectorAll('optgroup')];
    // WHY: 当前已选与更契合该角色（如快模型、跨服务商备用）的分组排在前面，减少误选。
    const ordered = [...groups].sort(groupOrder);
    for (const group of ordered) {
      const groupLabel = group.label;
      const all = groupOptions(group);
      const matched = all.filter((option) => `${groupLabel} ${option.text}`.toLowerCase().includes(query));
      if (!matched.length) continue;

      const heading = document.createElement('div');
      heading.className = 'model-picker-group';
      const icon = groupIcon?.(group);
      if (icon) heading.append(icon);
      heading.append(Object.assign(document.createElement('span'), { textContent: groupLabel }));
      list.append(heading);

      const open = query.length > 0 || expanded.has(groupLabel);
      let visible = matched;
      if (!open && matched.length > GROUP_CAP) {
        visible = matched.filter((option, index) => index < GROUP_CAP || option.selected || Boolean(option.dataset.role));
      }
      for (const option of visible) {
        const choice = optionButton(option, groupLabel);
        list.append(choice);
        options.push(choice);
      }
      const hiddenCount = matched.length - visible.length;
      if (hiddenCount > 0) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'mp-more';
        more.dataset.group = groupLabel;
        more.append(Object.assign(document.createElement('span'), { textContent: `展开其余 ${hiddenCount} 个` }), createElement(ChevronDown, { width: 13, height: 13, 'aria-hidden': 'true' }));
        more.addEventListener('click', () => {
          expanded.add(groupLabel);
          render();
          focusGroupOption(groupLabel, GROUP_CAP);
        });
        list.append(more);
      } else if (query.length === 0 && expanded.has(groupLabel) && matched.length > GROUP_CAP) {
        const less = document.createElement('button');
        less.type = 'button';
        less.className = 'mp-more';
        less.dataset.group = groupLabel;
        less.append(Object.assign(document.createElement('span'), { textContent: '收起' }), createElement(ChevronUp, { width: 13, height: 13, 'aria-hidden': 'true' }));
        less.addEventListener('click', () => {
          expanded.delete(groupLabel);
          render();
          focusMore(groupLabel);
        });
        list.append(less);
      }
    }
    if (!options.length) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = '没有匹配的模型，可以在「模型与连接」中添加服务商。';
      list.append(empty);
    }
    active = Math.max(0, options.findIndex((o) => o.getAttribute('aria-selected') === 'true'));
    markActive();
  };
  const update = () => {
    const option = select.selectedOptions[0];
    button.replaceChildren();
    const leading = decorate(select.value);
    if (leading) button.append(leading);
    const text = document.createElement('span');
    text.className = 'model-picker-label';
    text.textContent = option?.dataset.shortLabel ?? option?.text ?? '选择模型';
    const source = option?.parentElement;
    if (source instanceof HTMLOptGroupElement) {
      const name = Object.assign(document.createElement('span'), { textContent: text.textContent });
      const provider = Object.assign(document.createElement('small'), { textContent: source.label });
      text.replaceChildren(name, provider);
    }
    button.append(text, createElement(ChevronsUpDown, { width: 12, height: 14, 'aria-hidden': 'true' }));
    button.title = option?.text ?? '';
    button.setAttribute('aria-label', `${label}：${[...text.childNodes].map(n => n.textContent).join('，')}`);
    button.hidden = select.hidden;
    button.disabled = select.disabled;
    if (pop.matches(':popover-open')) render();
  };
  button.addEventListener('click', () => {
    if (pop.matches(':popover-open')) { pop.hidePopover(); return; }
    search.value = '';
    expanded.clear();
    render();
    place();
    pop.showPopover();
    search.focus();
  });
  search.addEventListener('input', render);
  pop.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      active = document.activeElement === search ? 0 : (active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % Math.max(1, options.length);
      markActive();
      options[active]?.focus();
    } else if (event.key === 'Enter' && document.activeElement === search) {
      event.preventDefault();
      options[active]?.click();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      pop.hidePopover();
      button.focus();
    }
  });
  pop.addEventListener('toggle', () => button.setAttribute('aria-expanded', String(pop.matches(':popover-open'))));
  window.addEventListener('resize', () => { if (pop.matches(':popover-open')) place(); });
  document.addEventListener('scroll', () => { if (pop.matches(':popover-open')) place(); }, true);
  new MutationObserver(update).observe(select, { childList: true, subtree: true, attributes: true });
  select.addEventListener('change', update);
  update();
}
