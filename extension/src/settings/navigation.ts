import { AudioLines, Database, FlaskConical, MessageSquare, MousePointer2, Palette, Puzzle, SlidersHorizontal, createElement } from 'lucide';
import { clearSettingsNotice } from './feedback.js';

const pages = [
  { id: 'models', label: '模型与连接', icon: SlidersHorizontal },
  { id: 'tasks', label: '对话', icon: MessageSquare },
  { id: 'web', label: '网页', icon: MousePointer2 },
  { id: 'plugins', label: '插件', icon: Puzzle },
  { id: 'voice', label: '语音', icon: AudioLines },
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'data', label: '记忆与数据', icon: Database },
  { id: 'labs', label: '实验功能', icon: FlaskConical },
] as const;
type SettingsPage = typeof pages[number]['id'];
type SettingsDestination = SettingsPage | 'connections' | 'preferences';
const aliases = { connections: 'models', preferences: 'web' } as const;

export function mountSettingsNavigation(beforeLeave: () => void): (page: SettingsDestination) => void {
  const nav = document.getElementById('settings-nav')!;
  const groups: Partial<Record<SettingsPage, string>> = { models: '基础', appearance: '个性化', labs: '高级' };
  const buttons = pages.map(page => {
    const heading = groups[page.id];
    if (heading) nav.append(Object.assign(document.createElement('span'), { className: 'nav-heading', textContent: heading }));
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.settingsPage = page.id;
    button.append(createElement(page.icon, { width: 16, height: 16, 'aria-hidden': 'true' }), document.createTextNode(page.label));
    nav.append(button);
    button.addEventListener('click', () => show(page.id));
    return button;
  });
  const show = (destination: SettingsDestination) => {
    const id = Object.hasOwn(aliases, destination) ? aliases[destination as keyof typeof aliases] : destination as SettingsPage;
    beforeLeave();
    clearSettingsNotice();
    window.scrollTo({ top: 0, behavior: 'instant' });
    for (const panel of document.querySelectorAll<HTMLElement>('[data-settings-panel]')) panel.hidden = panel.dataset.settingsPanel !== id;
    buttons.forEach(button => {
      button.classList.toggle('active', button.dataset.settingsPage === id);
      if (button.dataset.settingsPage === id) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    const active = nav.querySelector<HTMLElement>('.active');
    if (active && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
    document.getElementById('settings-page-title')!.textContent = pages.find(p => p.id === id)!.label;
    const search = new URLSearchParams(location.search);

    if (id !== 'voice') search.delete('readingTab');
    history.replaceState(null, '', `${location.pathname}${search.size ? `?${search}` : ''}#${id}`);
  };
  const fromHash = () => {
    const hash = location.hash.slice(1);
    if (hash === 'labs' && new URLSearchParams(location.search).has('readingTab')) return show('voice');
    show(pages.some(page => page.id === hash) || Object.hasOwn(aliases, hash) ? hash as SettingsDestination : 'models');
  };
  window.addEventListener('hashchange', fromHash);
  fromHash();
  return show;
}
