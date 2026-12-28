import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Api, AssistantMessage, Message, Model } from '@earendil-works/pi-ai';
import { ContextFit, PAGE_OBSERVATION_MARK, RUN_CONTEXT_HEADER, earlierResultContent } from './context-fit.js';
import { receiveHarnessFlags } from '../../shared/harness-flags.js';
import { createReadAttachmentTool } from './attached-files.js';

const model = { contextWindow: 1_000_000 } as Model<Api>;
const image = { type: 'image' as const, data: 'aW1hZ2U=', mimeType: 'image/png' };
const answer = (text: string, timestamp: number): AssistantMessage => ({ role: 'assistant', content: [{ type: 'text', text }], timestamp, usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 11, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, api: 'openai-completions', provider: 'fixture', model: 'fixture', stopReason: 'stop' });
const run = (id: number): Message[] => [
  { role: 'user', timestamp: id * 10, content: `${RUN_CONTEXT_HEADER}\n\nToday is 2026-11-17.\n${JSON.stringify({ task: { runId: `run-${id}`, goal: `原始目标${id}` }, page: { url: `https://site${id}.example/article` } })}` },
  { role: 'user', timestamp: id * 10 + 1, content: [{ type: 'text', text: `用户原话${id}\n\n${PAGE_OBSERVATION_MARK}]\n<page-content>${'历史页面'.repeat(1000)}</page-content>` }, image] },
  { role: 'toolResult', isError: false, toolName: 'snapshot', toolCallId: `read-${id}`, timestamp: id * 10 + 2, content: [{ type: 'text', text: `精确原文${id}${'页面内容'.repeat(1000)}` }, image] },
  { role: 'toolResult', isError: false, toolName: 'click', toolCallId: `write-${id}`, timestamp: id * 10 + 3, content: [{ type: 'text', text: `完成动作${id}${'写入结果'.repeat(1000)}` }] },
  answer(`本轮已得结论${id}`, id * 10 + 4),
];

test('已结束运行收拢较早的页面数据和图片，保留最近两轮，并能取回原文与原图', () => {
  const messages = [1, 2, 3, 4].flatMap(run);
  const before = JSON.stringify(messages);
  const view = new ContextFit().fit(messages, model, 15);
  const firstResult = view.find(m => m.role === 'toolResult' && m.toolCallId === 'read-1')!;
  assert.ok(!JSON.stringify(firstResult).includes('页面内容'), '旧页面应在未触及窗口阈值时被收拢');
  assert.match(JSON.stringify(firstResult), /earlier:read-1/);
  assert.ok(!JSON.stringify(firstResult).includes(image.data), '工具截图按需取回');
  assert.ok(JSON.stringify(view[1]).includes('用户原话1'));
  assert.ok(!JSON.stringify(view[1]).includes(image.data), '较早用户图按需取回');
  const imageName = /earlier:image:[a-f0-9]+/.exec(JSON.stringify(view[1]))?.[0];
  assert.ok(imageName);
  assert.ok(earlierResultContent(messages, imageName)?.some(part => part.type === 'image' && part.data === image.data));
  assert.ok(!JSON.stringify(view[1]).includes('历史页面'));
  assert.ok(JSON.stringify(view).includes('本轮已得结论1'));
  assert.ok(JSON.stringify(view[0]).includes('原始目标1'));
  assert.ok(JSON.stringify(view[3]).includes('完成动作1'));
  assert.deepEqual(view.slice(5), messages.slice(5), '最近两轮及当前运行保持完整');
  assert.deepEqual(earlierResultContent(messages, 'earlier:read-1'), [{ type: 'text', text: `精确原文1${'页面内容'.repeat(1000)}` }, image]);
  assert.equal(JSON.stringify(messages), before, '原始记录不得改变');
});

test('未归档运行在窗口压力下仍保留用户贴图和原话，随机长度下原始记录保持不变', () => {
  let seed = 918;
  for (let i = 0; i < 25; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const length = 1000 + seed % 10_000;
    const messages = run(1);
    messages[2] = { role: 'toolResult', isError: false, toolName: 'snapshot', toolCallId: 'big', timestamp: 12, content: [{ type: 'text', text: 'x'.repeat(length) }] };
    const before = JSON.stringify(messages);
    const view = new ContextFit().fit(messages, { ...model, contextWindow: 1000 }, 4);
    assert.ok(JSON.stringify(view[1]).includes('用户原话1'));
    assert.ok(JSON.stringify(view[1]).includes(image.data), '用户图片应保持可见');
    assert.equal(JSON.stringify(messages), before);
  }
});

test('多个页面观察之间和之后的用户补充保持完整，缺少结束边界时不裁剪', () => {
  const messages = [1, 2, 3, 4].flatMap(run);
  messages[1] = { role: 'user', timestamp: 11, content: `先看材料\n${PAGE_OBSERVATION_MARK}]\n<page-content>${'页面甲'.repeat(1000)}</page-content>\n不要发送，等我确认。\n${PAGE_OBSERVATION_MARK}]\n<page-content>${'页面乙'.repeat(1000)}</page-content>\n只改我指定的字段。` };
  const view = new ContextFit().fit(messages, model, 15);
  assert.ok(JSON.stringify(view[1]).includes('不要发送，等我确认。'));
  assert.ok(JSON.stringify(view[1]).includes('只改我指定的字段。'));
  assert.ok(!JSON.stringify(view[1]).includes('页面甲'));
  assert.ok(!JSON.stringify(view[1]).includes('页面乙'));
  messages[1] = { role: 'user', timestamp: 11, content: `原话${PAGE_OBSERVATION_MARK}]${'未封闭页面'.repeat(1000)}\n不要发送` };
  assert.deepEqual(new ContextFit().fit(messages, model, 15)[1], messages[1]);
  messages[1] = { role: 'user', timestamp: 11, content: `原话\n${PAGE_OBSERVATION_MARK}]\n[Tab is unchanged.]\n\n不要发送，等我确认。\n附件原文：\n<page-content>${'用户附件'.repeat(1000)}</page-content>` };
  assert.deepEqual(new ContextFit().fit(messages, model, 15)[1], messages[1], '未变化的观察不能把后面的用户附件当成页面内容');
});

test('纯文字模型仍可回读带截图的历史工具结果中的原文', async () => {
  const tool = createReadAttachmentTool(() => [], undefined, () => false, () => [{ type: 'text', text: '订单编号 ABC123' }, image]);
  const result = await tool.execute('read', { name: 'earlier:order', query: 'ABC123' }, undefined, undefined as never, undefined as never);
  assert.match(JSON.stringify(result.content), /ABC123/);
  assert.ok(!JSON.stringify(result.content).includes(image.data));
});

test('同一任务连续多轮已有结论时也按已结束轮次收拢，当前运行不受影响', () => {
  const messages = [1, 2, 3, 4].flatMap(run).map(message => message.role === 'user' && typeof message.content === 'string'
    ? { ...message, content: message.content.replace(/run-\d/g, 'same-task') } : message);
  const view = new ContextFit().fit(messages, model, 15);
  assert.ok(!JSON.stringify(view[2]).includes('页面内容'));
  assert.deepEqual(view.slice(5), messages.slice(5));
});

test('同轮内的 [GOAL CHECK] 续做片段不会把首轮观察和截图当作旧轮裁掉', () => {
  const initial = run(1);
  const checkRetry = (n: number): Message[] => [
    { role: 'user', timestamp: 100 + n * 10, content: `${RUN_CONTEXT_HEADER}\n\nToday is 2026-12-10.\n${JSON.stringify({ task: { runId: 'run-1', goal: '原始目标1' }, page: { url: 'https://site1.example/article' } })}` },
    { role: 'user', timestamp: 100 + n * 10 + 1, content: '[GOAL CHECK] Review your last result against the user\'s request.' },
    answer(`复核第 ${n} 次：还没打开`, 100 + n * 10 + 2),
  ];
  const messages = [...initial, ...checkRetry(1), ...checkRetry(2), ...checkRetry(3)];
  const floor = messages.length - 3;
  const view = new ContextFit().fit(messages, model, floor);
  const snap = view.find(m => m.role === 'toolResult' && m.toolCallId === 'read-1')!;
  assert.ok(JSON.stringify(snap).includes(image.data), '同轮核对重试不应裁掉首轮截图');
  assert.ok(JSON.stringify(snap).includes('页面内容'), '同轮核对重试不应裁掉首轮观察');
});

const fitAll = (fit: ContextFit, runs: number, target: Model<Api>, now: number): Message[] => {
  const messages = Array.from({ length: runs }, (_, index) => run(index + 1)).flat();

  return fit.fit(messages, target, messages.length - 5, undefined, now);
};

const sharedPrefix = (before: readonly Message[], after: readonly Message[]): number => {
  let same = 0;
  while (same < before.length && JSON.stringify(before[same]) === JSON.stringify(after[same])) same += 1;

  return same;
};

test('接连开新任务时，已发过的历史逐字不变；缓存过期、换模型或攒够体量才一次归档', () => {
  const fit = new ContextFit();
  let before = fitAll(fit, 1, model, 0);
  for (let runs = 2; runs <= 6; runs += 1) {
    const after = fitAll(fit, runs, model, runs * 60_000);
    assert.equal(sharedPrefix(before, after), before.length, `第 ${runs} 个任务改写了前面的历史`);
    before = after;
  }
  const expired = fitAll(fit, 7, model, 6 * 60_000 + 16 * 60_000);
  assert.ok(!JSON.stringify(expired[2]).includes('页面内容'), '缓存过期后应归档');
  assert.ok(JSON.stringify(expired[27]).includes('页面内容'), '最近两轮不归档');
  const next = fitAll(fit, 8, model, 23 * 60_000);
  assert.equal(sharedPrefix(expired, next), expired.length, '归档之后又重新保持不变');
  const switched = fitAll(fit, 9, { ...model, id: 'other' } as Model<Api>, 24 * 60_000);
  assert.ok(!JSON.stringify(switched[27]).includes('页面内容'), '换模型时一次归档到位');
});

test('历史超过体量时归档，关掉开关则每个任务都归档', () => {
  const small = { contextWindow: 20_000 } as Model<Api>;
  const fit = new ContextFit();
  for (let runs = 1; runs <= 3; runs += 1) fitAll(fit, runs, small, runs);
  assert.ok(!JSON.stringify(fitAll(fit, 6, small, 6)[2]).includes('页面内容'));
  receiveHarnessFlags({ batchArchive: false });
  const old = new ContextFit();
  for (let runs = 1; runs <= 3; runs += 1) fitAll(old, runs, model, runs);
  const fourth = fitAll(old, 4, model, 4);
  receiveHarnessFlags(undefined);
  assert.ok(!JSON.stringify(fourth[2]).includes('页面内容'));
});

test('运行说明的 JSON 后面紧跟网站提示时，仍认得出是一次独立任务', () => {
  const messages = [1, 2, 3, 4].flatMap(run).map(message => message.role === 'user' && typeof message.content === 'string'
    ? { ...message, content: `${message.content}# Built-in website methods\nUse {"a":1}` } : message);
  const view = new ContextFit().fit(messages, model, 15);
  assert.ok(!JSON.stringify(view[2]).includes('页面内容'));
  assert.deepEqual(view.slice(5), messages.slice(5));
});

test('“页面没变化”只在原文下一轮还看得到时才能说', () => {
  const fit = new ContextFit();
  const page = (id: number) => `用户原话${id}\n\n${PAGE_OBSERVATION_MARK}]`;
  fitAll(fit, 3, model, 0);
  assert.equal(fit.showsInNextRun(page(3), []), true);
  assert.equal(fit.showsInNextRun(page(2), []), true);
  assert.equal(fit.showsInNextRun(page(1), []), false, '下一轮开始时它已在归档范围内');
  assert.equal(fit.showsInNextRun('从没读过的页面', []), false);
  assert.equal(new ContextFit().showsInNextRun(page(1), []), false, '还没发过任何内容时不能说没变化');
  fit.forgetSent();
  assert.equal(fit.showsInNextRun(page(3), run(1)), false, '删改历史后按现有记录判断');
});

test('抓取结果超过显示上限时，后面的内容能按名字取回', () => {
  const body = `${'前'.repeat(20_000)}尾部编号 Z9`;
  const messages: Message[] = [...run(1).slice(0, 2), { role: 'toolResult', isError: false, toolName: 'fetch', toolCallId: 'f1', timestamp: 12, content: [{ type: 'text', text: body }] }];
  const shown = JSON.stringify(new ContextFit().fit(messages, model, 0)[2]);
  assert.ok(shown.length < 17_000);
  assert.match(shown, /earlier:f1/);
  assert.ok(!shown.includes('Z9'));
  assert.ok(JSON.stringify(earlierResultContent(messages, 'earlier:f1')).includes('Z9'));
});

test('每个任务都抓了很长的网页时，按实际发出的长度决定归档，归档后的说明不自相矛盾', () => {
  const fetched = (id: number): Message[] => run(id).map(message => message.role === 'toolResult' && message.toolName === 'snapshot'
    ? { ...message, toolName: 'fetch', content: [{ type: 'text', text: '长'.repeat(100_000) }] } : message);
  const fit = new ContextFit();
  const send = (runs: number, now: number) => { const messages = Array.from({ length: runs }, (_, index) => fetched(index + 1)).flat(); return fit.fit(messages, model, messages.length - 5, undefined, now); };
  let before = send(1, 0);
  for (let runs = 2; runs <= 5; runs += 1) { const after = send(runs, runs); assert.equal(sharedPrefix(before, after), before.length, `第 ${runs} 个任务`); before = after; }
  const archived = JSON.stringify(send(6, 60 * 60_000)[2]);
  assert.match(archived, /earlier:read-1/);
  assert.ok(!archived.includes('Showing the first'), '已归档的结果不再说“显示前 16000 字”');
});

test('连续调用 fit 复用归档与裁剪后的稳定消息引用，且包含嵌套 details 与 image 参数时尺寸与原逻辑一致', () => {
  const fit = new ContextFit();
  const extraImage = { type: 'image' as const, data: 'QUJDREVGRw==', mimeType: 'image/png' };
  const nestedAssistant: AssistantMessage = {
    role: 'assistant',
    timestamp: 45,
    api: 'openai-completions',
    provider: 'fixture',
    model: 'fixture',
    stopReason: 'toolUse',
    usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    content: [
      { type: 'toolCall', id: 'tc-nested', name: 'custom_tool', arguments: { details: { huge: 'x'.repeat(2000) }, preview: extraImage, payload: 'p'.repeat(1500) } },
    ],
  };
  const bigFetch: Message = {
    role: 'toolResult',
    isError: false,
    toolName: 'fetch',
    toolCallId: 'tc-nested',
    timestamp: 46,
    details: { raw: 'd'.repeat(5000) },
    content: [{ type: 'text', text: '正文内容'.repeat(6000) }, extraImage],
  };
  const messages: Message[] = [...[1, 2, 3, 4].flatMap(run), nestedAssistant, bigFetch];
  const floor = 20;

  let firstCharsBefore = 0;
  let firstCharsAfter = 0;
  const view1 = fit.fit(messages, model, floor, rec => {
    if (rec.reason === 'completed-runs') { firstCharsBefore = rec.charsBefore; firstCharsAfter = rec.charsAfter; }
  }, 100_000);
  const view2 = fit.fit(messages, model, floor, undefined, 105_000);

  const refSize = (message: Message): number => {
    let images = 0;
    const json = JSON.stringify(message, (key, value: unknown) => {
      if (key === 'details') return undefined;
      if (value && typeof value === 'object' && 'type' in value && value.type === 'image') { images += 1; return undefined; }
      return value;
    });
    return json.length + images * 4000;
  };
  assert.equal(firstCharsBefore, messages.reduce((sum, m) => sum + refSize(m), 0), '缓存计算出的原始总字符数必须与 replacer 参考值逐字节一致');
  assert.ok(firstCharsAfter < firstCharsBefore);

  assert.equal(view1.length, view2.length);
  for (let i = 0; i < view1.length; i += 1) {
    assert.equal(view1[i], view2[i], `第 ${i} 条已裁剪/归档消息在连续请求间应复用同一对象引用`);
  }
});

test('模型拒绝已截断的本轮结果后仍能再次缩短，保留原文并在下限停下', () => {
  const fit = new ContextFit();
  const text = '详情'.repeat(45_000);
  const messages: Message[] = [answer('读取', 1), { role: 'toolResult', toolCallId: 'large', toolName: 'snapshot', timestamp: 2, isError: false, content: [{ type: 'text', text }] }];
  let size = JSON.stringify(fit.fit(messages, model, 0)).length;
  assert.ok(size < text.length);
  let retries = 0;
  for (let next = fit.afterOverflow(messages, model, 0); next; next = fit.afterOverflow(messages, model, 0)) {
    const shorter = JSON.stringify(next).length;
    assert.ok(shorter < size);
    assert.ok(++retries < 20);
    size = shorter;
  }
  assert.ok(retries > 0);
  assert.deepEqual(earlierResultContent(messages, 'earlier:large'), [{ type: 'text', text }]);
});

test("连续密集的附件搜索命中也受文本预算约束，并提供继续读取的位置", async () => {
  const tool = createReadAttachmentTool(() => [], undefined, () => true, () => [{ type: "text", text: "abc ".repeat(14000) }]);
  const result = await tool.execute("search", { name: "earlier:large", query: "abc" }, undefined, undefined, undefined as never);
  const body = result.content[0]!;
  assert.ok(body.type === "text" && body.text.length < 17000);
  assert.match(body.text, /continue at offset 16000/);
});

test("同名图片按附件顺序选择最新版本", async () => {
  const name="demo.png",mimeType="image/png";
  const tool=createReadAttachmentTool(()=>[
    {type:"file",name,mimeType,format:"image",dataBase64:"old"},
    {type:"image",name,mimeType,dataBase64:"new"},
  ] as never);
  const result=await tool.execute("read",{name},undefined,undefined as never,undefined as never);
  assert.equal(result.content.find(part=>part.type==="image")?.data,"new");
});
