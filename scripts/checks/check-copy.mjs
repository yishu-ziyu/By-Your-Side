import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argv = new Set(process.argv.slice(2));
const showAll = argv.has('--all');
const strict = argv.has('--strict');
const asJson = argv.has('--json');

const BANNED = [
  [/Agent/, '助手'], [/问 ?AI|要 ?AI|AI ?助手/, '助手'], [/成员/, '助手 / 页面'],
  [/停下|收手|停手|停住|终止/, '中止 / 暂停'], [/已停止(?!回答)/, '已中止'], [/停下/, '中止'], [/结果待确认/, '结果未知'],
  [/检查点|伴随进程|基线|复活|控制权|移交|名册|请了人|工件|本地池/, '白话'],
  [/令牌|凭据/, '密钥 / 登录'], [/诊断日志/, '诊断记录'], [/忘掉/, '忘记'], [/截屏/, '截图'], [/删掉/, '删除'],
  [/(?<![A-Za-z_.])(API )?[Kk]ey(?![A-Za-z_])/, '密钥'],
];

const MODEL_FACING = /^(extension\/src\/(background\/exec\/|content\/domops|inproc\/shims|background\/marginalia|background\/nudge)|shared\/task-next-step)/;
const UI_SURFACE = /^(extension\/src\/(sidepanel|settings|content)\/|extension\/[^/]+\.html$)/;
const MODEL_TEXT = /操作未执行|worker|父 Agent|snapshot|^\s*用户/;
const CJK = /[一-鿿]/;

const VAGUE_BUTTON = /^(?:确定|提交|是|否|好的|点击这里|点这里|点此|点击此处)$/;
const ARE_YOU_SURE = /(?:你)?(?:确定|确认)要.{0,30}[？?]?$|^(?:你)?确定吗[？?]?$|是否确定/;
const GENERIC_ERROR = /^(?:出错了|操作失败|请求失败|加载失败|保存失败|发送失败|连接失败|复制失败|导入失败|导出失败|执行失败|未知错误|发生错误|系统异常|无效输入)[。！!.]*$/;
const CODE_LEAK = /\b(?:null|undefined|NaN|\[object Object\])\b/;
const ERROR_MAPPER = /\b(?:explain|plain|format|friendly|map|humanize|describe)[A-Za-z]*\s*\(/;
const RAW_ERROR_SINK = [
  /\b[A-Za-z_$][\w$]*\.(?:textContent|innerText)\s*=\s*(?:[^;\n]*\b(?:err|error|cause|exception)\s+instanceof\s+Error\s*\?\s*(?:err|error|cause|exception)\.message|\s*(?:err|error|cause|exception)\.message\b)/,
  /\b(?:opts\.)?(?:notice|showToast|showError|setStatus|appBar)\s*\([^)\n]*\b(?:err|error|cause|exception)\s+instanceof\s+Error\s*\?\s*(?:err|error|cause|exception)\.message/,
];
const BUTTON_ASSIGN = /\b([A-Za-z_$][\w$]*)\.(?:textContent|innerText)\s*=\s*(["'`])([^"'`\n]+)\2/;
const BUTTON_IDENT = /(?:btn|button|ok|confirm|cancel|submit|del|delete|save|close|retry|copy|link|action|tab|cta)$/i;
const BUTTON_TAG = /<button\b[^>]*>([^<]+)<\/button>/gi;
const ERROR_LINE = /\b(?:error|err|fail|notice|setStatus|errorCards|showError)\b/i;

async function files(dir) {
  const out = [];

  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) { if (entry.name !== 'vendor') out.push(...await files(full)); }
    else if (/\.(ts|tsx|mts)$/.test(entry.name) && !/\.(test|spec|sim)\./.test(entry.name)) out.push(full);
  }

  return out;
}

function literals(src) {
  const out = [];
  let i = 0;
  let line = 1;

  const canRegex = () => /[(,=:[!&|?{};]\s*$|^\s*$/.test(src.slice(Math.max(0, i - 40), i).split('\n').at(-1));
  const skipRegex = () => {
    let inClass = false;
    i += 1;

    while (i < src.length && src[i] !== '\n' && (inClass || src[i] !== '/')) {
      if (src[i] === '\\') i += 1;
      else if (src[i] === '[') inClass = true;
      else if (src[i] === ']') inClass = false;
      i += 1;
    }
    i += 1;
  };
  const skipComment = () => {
    if (src[i] === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i += 1; return true; }
    if (src[i] === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line += 1; i += 1; }
      i += 2;
      return true;
    }

    return false;
  };

  const take = (quote) => {
    const startLine = line;
    let text = '';
    i += 1;

    while (i < src.length && src[i] !== quote) {
      if (src[i] === '\\') { text += src[i + 1] ?? ''; i += 2; continue; }

      if (quote === '`' && src[i] === '$' && src[i + 1] === '{') {
        out.push([startLine, text]);
        text = ' ';
        let depth = 1;
        i += 2;

        while (i < src.length && depth) {
          if (skipComment()) continue;
          if (src[i] === '{') depth += 1;
          else if (src[i] === '}') depth -= 1;
          else if (src[i] === '\n') line += 1;
          else if (src[i] === '"' || src[i] === "'" || src[i] === '`') { take(src[i]); continue; }
          else if (src[i] === '/' && canRegex()) { skipRegex(); continue; }
          i += 1;
        }
        continue;
      }

      if (src[i] === '\n') line += 1;
      text += src[i];
      i += 1;
    }
    i += 1;
    out.push([startLine, text]);
  };

  while (i < src.length) {
    const c = src[i];

    if (skipComment()) continue;
    else if (c === '"' || c === "'" || c === '`') take(c);
    else if (c === '/' && canRegex()) skipRegex();
    else { if (c === '\n') line += 1; i += 1; }
  }

  return out;
}

const hits = [];
const reviews = [];
const seenReview = new Set();

function addReview(kind, file, line, snippet, reason) {
  const key = `${kind}:${file}:${line}:${snippet}`;

  if (seenReview.has(key)) return;
  seenReview.add(key);
  reviews.push({ kind, file, line, snippet: snippet.replace(/\s+/g, ' ').trim().slice(0, 64), reason });
}

function check(file, line, text, sourceLine) {
  if (!CJK.test(text) || MODEL_TEXT.test(text) || /copy-ok/.test(sourceLine)) return;

  for (const [word, use] of BANNED) {
    const m = text.match(word);

    if (m) hits.push(`${file}:${line}  「${m[0]}」→ ${use}  ${text.replace(/\s+/g, ' ').trim().slice(0, 60)}`);
  }

  if (!UI_SURFACE.test(file)) return;
  const trimmed = text.replace(/\s+/g, ' ').trim();

  if (ARE_YOU_SURE.test(trimmed)) {
    addReview('vague-control', file, line, trimmed, '避免反问「确定吗/确定要」；标题直接写动作与对象并说明后果');
  }
  if (GENERIC_ERROR.test(trimmed) && (ERROR_LINE.test(sourceLine) || /headline|title|reason/.test(sourceLine))) {
    addReview('generic-error', file, line, trimmed, '短报错未说明原因与下一步，确认上下文是否已补全解法');
  }
  if (CODE_LEAK.test(trimmed) && !/[{}<>=;]/.test(trimmed)) {
    addReview('generic-error', file, line, trimmed, '中文界面文案里出现代码值，改成用户能看懂的表达');
  }
  if (/[！!]/.test(trimmed) && ERROR_LINE.test(sourceLine) && /失败|出错|无法|不能|错误|异常|超时|断开/.test(trimmed)) {
    addReview('generic-error', file, line, trimmed, '报错不使用感叹号，改用句号');
  }
}

function checkUiLines(file, lines) {
  if (!UI_SURFACE.test(file)) return;

  lines.forEach((sourceLine, index) => {
    const line = index + 1;

    if (/copy-ok|console\./.test(sourceLine)) return;

    if (!ERROR_MAPPER.test(sourceLine)) {
      for (const re of RAW_ERROR_SINK) {
        const m = sourceLine.match(re);

        if (m) {
          addReview('raw-error', file, line, m[0], '疑似直接展示 error.message，应映射成白话原因与下一步');
          break;
        }
      }
    }

    const btn = sourceLine.match(BUTTON_ASSIGN);

    if (btn && BUTTON_IDENT.test(btn[1]) && VAGUE_BUTTON.test(btn[3].trim())) {
      addReview('vague-control', file, line, btn[3].trim(), '按钮文案应写「动词 + 对象」，避免只写「确定/提交」');
    }

    for (const m of sourceLine.matchAll(BUTTON_TAG)) {
      const label = m[1].trim();

      if (VAGUE_BUTTON.test(label)) {
        addReview('vague-control', file, line, label, '按钮文案应写「动词 + 对象」，避免只写「确定/提交」');
      }
    }
  });
}

for (const full of [...await files(path.join(repo, 'extension/src')), ...await files(path.join(repo, 'shared'))]) {
  const file = path.relative(repo, full);

  if (MODEL_FACING.test(file)) continue;
  const src = await readFile(full, 'utf8');
  const lines = src.split('\n');

  checkUiLines(file, lines);

  for (const [startLine, raw] of literals(src)) {
    raw.split('\n').forEach((part, i) => {
      const sourceLine = lines[startLine + i - 1] ?? '';

      if (!/console\./.test(sourceLine)) check(file, startLine + i, part.replace(/\/\*.*?\*\/|<[^>]*>/g, ' '), sourceLine);
    });
  }
}

const AGENT_UI_LINE = /TaskActionRejected\(|kind: ?["'](?:notice|error)["']/;

for (const full of await files(path.join(repo, 'agent/src'))) {
  const file = path.relative(repo, full);
  const src = await readFile(full, 'utf8');
  const lines = src.split('\n');

  for (const [startLine, raw] of literals(src)) {
    const sourceLine = lines[startLine - 1] ?? '';

    if (AGENT_UI_LINE.test(sourceLine)) check(file, startLine, raw, sourceLine);
  }
}

for (const name of await readdir(path.join(repo, 'extension'))) {
  if (!name.endsWith('.html')) continue;
  const file = `extension/${name}`;
  const lines = (await readFile(path.join(repo, 'extension', name), 'utf8')).split('\n');

  checkUiLines(file, lines);
  lines.forEach((line, i) => check(file, i + 1, line.replace(/<(script|style)[\s\S]*?<\/\1>|<[^>]*>/g, ' '), line));
}

if (asJson) {
  console.log(JSON.stringify({ errors: hits, review: reviews }, null, 2));
  if (hits.length || (strict && reviews.length)) process.exit(1);
  process.exit(0);
}

const KIND_LABELS = [
  ['raw-error', '原始异常直出界面'],
  ['vague-control', '含糊按钮 / 反问确认'],
  ['generic-error', '无解短报错 / 报错语气'],
];

function formatReviews() {
  const lines = [];

  for (const [kind, title] of KIND_LABELS) {
    const group = reviews.filter((r) => r.kind === kind);

    if (!group.length) continue;
    lines.push(`? ${title}（${group.length}）`);
    const shown = showAll ? group : group.slice(0, 4);

    for (const r of shown) lines.push(`  ${r.file}:${r.line}  「${r.snippet}」— ${r.reason}`);
    if (!showAll && group.length > shown.length) lines.push(`  … 其余 ${group.length - shown.length} 处，加 --all 查看全部`);
  }

  return lines.join('\n');
}

if (hits.length) {
  console.error(`界面用词：${hits.length} 处用了术语表「不再用」的词。确实要用时在那一行写 // WHY: copy-ok 原因。\n${hits.join('\n')}`);
  if (reviews.length) console.error(`\n另有 ${reviews.length} 处文案质量待复核（加 --all 查看全部）：\n${formatReviews()}`);
  process.exit(1);
}

if (reviews.length) {
  console.log(`界面用词：术语通过，另有 ${reviews.length} 处待复核（确认无误可在同行写 // WHY: copy-ok 原因）\n${formatReviews()}`);
  if (strict) process.exit(1);
  process.exit(0);
}

console.log('界面用词：通过');
