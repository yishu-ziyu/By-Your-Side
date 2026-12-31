import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installBrowseLog } from './browse-log.js';
import { onPageChange } from './page-change.js';
import { installNudge } from './nudge.js';
import { NUDGE_KEY, NUDGE_PAGE } from '../shared/nudge.js';

function page(reply?: () => Promise<{ again: boolean }>) {
  const navigation = new EventTarget();
  const win = Object.assign(new EventTarget(), { navigation });
  const doc = Object.assign(new EventTarget(), {
    hidden: false, title: '读书', visibilityState: 'visible',
    querySelector: () => null, body: { innerText: '正文'.repeat(100) },
  });
  let preference: (changes: object, area: string) => void;
  const messages: { type: string; interacted?: boolean }[] = [];
  const chrome = {
    runtime: {
      id: 'test', onMessage: { addListener() {} },
      async sendMessage(message: { type: string; interacted?: boolean }) {
        messages.push(message);
        return reply ? reply() : { again: !message.interacted };
      },
    },
    storage: {
      local: { get: async () => ({}) },
      onChanged: { addListener(fn: typeof preference) { preference = fn; } },
    },
  };
  const location = { href: 'https://example.com/a' };
  Object.assign(win, { top: win, getSelection: () => null });
  Object.assign(globalThis, { window: win, document: doc, location, chrome, Element: class {} });
  return {
    win, messages, location,
    enable(on: boolean) { preference({ [NUDGE_KEY]: { newValue: on } }, 'local'); },
    visible(on: boolean) {
      doc.hidden = !on;
      doc.visibilityState = on ? 'visible' : 'hidden';
      doc.dispatchEvent(new Event('visibilitychange'));
    },
    navigate(path: string) {
      location.href = 'https://example.com/' + path;
      navigation.dispatchEvent(new Event('currententrychange'));
    },
  };
}

test('新网页在隐藏或跳转后不再补报旧标题，切回只登记当前页一次', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const p = page();
  installBrowseLog();
  p.visible(false);
  t.mock.timers.tick(1000);
  assert.equal(p.messages.length, 0);
  p.navigate('b');
  p.visible(true);
  t.mock.timers.tick(500);
  p.navigate('c');
  t.mock.timers.tick(500);
  assert.equal(p.messages.length, 0);
  t.mock.timers.tick(300);
  p.navigate('c');
  p.visible(false);
  p.visible(true);
  t.mock.timers.tick(5000);
  assert.equal(p.messages.length, 1);
});

test('建议不提前创建界面，停留只累计可见时间，切页重新计时，关闭后不再上报', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const p = page();
  installNudge();
  await Promise.resolve();
  t.mock.timers.tick(20000);
  p.enable(true);
  t.mock.timers.tick(9000);
  p.visible(false);
  t.mock.timers.tick(60000);
  p.visible(true);
  t.mock.timers.tick(5999);
  assert.equal(p.messages.length, 0);
  t.mock.timers.tick(1);
  assert.equal(p.messages[0]?.type, NUDGE_PAGE);
  assert.equal(p.messages[0]?.interacted, false);
  await new Promise<void>(resolve => setImmediate(resolve));
  p.win.dispatchEvent(new Event('scroll'));
  t.mock.timers.tick(1000);
  assert.equal(p.messages[1]?.interacted, true);
  p.navigate('b');
  t.mock.timers.tick(14999);
  assert.equal(p.messages.length, 2);
  t.mock.timers.tick(1);
  assert.equal(p.messages[2]?.interacted, false);
  p.navigate('c');
  p.enable(false);
  t.mock.timers.tick(60000);
  assert.equal(p.messages.length, 3);
});

test('支持站内导航的浏览器无轮询，缺少导航接口时仅在前台检查站内跳转', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const p = page();
  const modern = new AbortController();
  const seen: string[] = [];
  onPageChange(() => seen.push(p.location.href), modern.signal);
  p.location.href += '/live';
  t.mock.timers.tick(20000);
  assert.equal(seen.length, 0);
  p.win.navigation.dispatchEvent(new Event('currententrychange'));
  assert.equal(seen.at(-1), p.location.href);
  modern.abort();
  Object.assign(p.win, { navigation: undefined });
  const legacy = new AbortController();
  onPageChange(() => seen.push(p.location.href), legacy.signal);
  p.visible(false);
  p.location.href += '/hidden';
  t.mock.timers.tick(10000);
  assert.notEqual(seen.at(-1), p.location.href);
  p.visible(true);
  assert.equal(seen.at(-1), p.location.href);
  p.location.href += '/next';
  t.mock.timers.tick(1000);
  assert.equal(seen.at(-1), p.location.href);
  legacy.abort();
  p.location.href += '/stopped';
  t.mock.timers.tick(10000);
  assert.notEqual(seen.at(-1), p.location.href);
});

test('建议忽略上一页的迟到回复，需重试的请求只在前台到期时重发', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let resolveOld!: (reply: { again: boolean }) => void;
  const old = new Promise<{ again: boolean }>(resolve => { resolveOld = resolve; });
  const p = page(() => p.messages.length === 1 ? old : Promise.resolve({ again: true }));
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  const life = new AbortController();
  installNudge(life.signal);
  p.enable(true);
  t.mock.timers.tick(15000);
  p.navigate('b');
  p.win.dispatchEvent(new Event('scroll'));
  resolveOld({ again: false });
  await flush();
  t.mock.timers.tick(15000);
  assert.equal(p.messages[1]?.interacted, true);
  await flush();
  t.mock.timers.tick(29999);
  assert.equal(p.messages.length, 2);
  p.visible(false);
  t.mock.timers.tick(1000);
  assert.equal(p.messages.length, 2);
  p.visible(true);
  t.mock.timers.tick(1);
  assert.equal(p.messages.length, 3);
  life.abort();
  await flush();
  t.mock.timers.tick(60000);
  assert.equal(p.messages.length, 3);
});
