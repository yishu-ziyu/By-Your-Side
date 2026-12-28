import { randomId } from '../shared/random-id.js';

export const EVENT_QUESTION = '这个时间对应的是什么活动？只回活动名称，不超过 16 个字，不要标点，不要解释。';

export interface SelectionEvent {
  start: Date;
  timed: boolean;
}

const MAX_CHARS = 48;

const TITLE_LIMIT = 60;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const LOCAL = /(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)/;

const NUMERIC = /(?<![\w.])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/;

const MONTH = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

const NAMED = new RegExp(`\\b(?<month>${MONTH})\\.?\\s+(?<day>\\d{1,2})(?!\\d)(?:st|nd|rd|th)?(?:,?\\s*(?<year>\\d{4}))?`, 'i');

// WHY: 日在前时月份要大写，否则「5 may be late」里的 may 会被当成五月；前面紧挨冒号的是分钟，不是日。
const DAY_FIRST = new RegExp(`(?<![\\w.]|[:：]\\s*)(?<day>\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?<month>${MONTH.replace(/\b[a-z]/g, letter => letter.toUpperCase()).replace(/\?:[A-Z]/g, part => part.toLowerCase())}|${MONTH.toUpperCase()})\\b\\.?(?:,?\\s*(?<year>\\d{4}))?`);

const CLOCK = /(\d{1,2})\s*(?::|：|点|时)\s*(\d{1,2}|半)?/;

const HALF_DAY = /凌晨|早上|上午|中午|下午|傍晚|晚上|夜里|晚(?=\s*\d)|(?<![a-z])[ap]m\b/i; // WHY: hardcode-ok 日期时间写法本身就是固定词表，只用来换算钟点

const PERIOD: Record<string, 'dawn' | 'noon' | 'afternoon' | 'night'> = { 凌晨: 'dawn', am: 'dawn', 中午: 'noon', 下午: 'afternoon', 傍晚: 'afternoon', pm: 'afternoon', 晚上: 'night', 晚: 'night', 夜里: 'night' };

function hourOfDay(hour: number, half = ''): number {
  switch (PERIOD[half]) {
    case 'dawn': return hour === 12 ? 0 : hour;
    case 'noon': return hour < 10 ? hour + 12 : hour;
    case 'afternoon': return hour < 12 ? hour + 12 : hour;
    // WHY: 「31日晚上12点」「晚上1点」说的是过了零点，日期要落到第二天。
    case 'night': return hour < 5 ? hour + 24 : hour <= 12 ? hour + 12 : hour;
    default: return hour;
  }
}

export function parseSelectionEvent(text: string, now = new Date()): SelectionEvent | null {
  if (text.length > MAX_CHARS) return null;
  const local = LOCAL.exec(text);
  const numeric = local ? null : NUMERIC.exec(text);
  const named = local || numeric ? null : DAY_FIRST.exec(text) ?? NAMED.exec(text);
  const found = local ?? numeric ?? named;

  if (!found) return null;
  const month = local ? Number(local[2]) : numeric ? Number(numeric[2]) : MONTHS.indexOf(named!.groups!.month!.slice(0, 3).toLowerCase()) + 1;
  const day = Number(local ? local[3] : numeric ? numeric[3] : named!.groups!.day);
  const stated = local ? local[1] : numeric ? numeric[1] : named!.groups!.year;
  const rest = text.slice(found.index + found[0].length);
  const clock = CLOCK.exec(rest) ?? /(\d{1,2})\s*(am|pm)/i.exec(rest);
  const half = HALF_DAY.exec(rest)?.[0].toLowerCase();
  const hour = clock ? Number(clock[1]) : 0;
  const minute = clock?.[2] === '半' ? 30 : Number(clock?.[2]) || 0;

  let year = stated ? Number(stated) : now.getFullYear();
  const shifted = clock ? hourOfDay(hour, half) : 0;
  const at = () => new Date(year, month - 1, day, shifted, minute);

  if (!stated && at().getTime() < now.getTime() - 86_400_000) year += 1;
  const date = new Date(year, month - 1, day);

  if (date.getMonth() !== month - 1 || date.getDate() !== day || hour > 23 || minute > 59) return null;

  return { start: at(), timed: !!clock };
}

const pad = (value: number) => String(value).padStart(2, '0');

const day = (date: Date) => `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;

const moment = (date: Date) => `${day(date)}T${pad(date.getHours())}${pad(date.getMinutes())}00`;

const escaped = (value: string) => value.replace(/[\\;,]/g, mark => `\\${mark}`).replace(/\r?\n/g, '\\n');

export function eventFile(event: SelectionEvent, title: string, source: { text: string; url: string }): string {
  const end = new Date(event.start);

  if (event.timed) end.setHours(end.getHours() + 1);
  else end.setDate(end.getDate() + 1);
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');

  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//By Your Side//Selection//ZH', 'BEGIN:VEVENT',
    `UID:${randomId()}`, `DTSTAMP:${stamp}`,
    event.timed ? `DTSTART:${moment(event.start)}` : `DTSTART;VALUE=DATE:${day(event.start)}`,
    event.timed ? `DTEND:${moment(end)}` : `DTEND;VALUE=DATE:${day(end)}`,
    `SUMMARY:${escaped(title)}`, `DESCRIPTION:${escaped(`${source.text}\n${source.url}`)}`, `URL:${source.url}`,
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}

export function renderSelectionEvent(event: SelectionEvent, source: { text: string; title: string; url: string }): { element: HTMLElement; settle(answer: string | null): void } {
  const element = document.createElement('div');
  element.className = 'event';
  const title = document.createElement('input');
  title.type = 'text';
  title.placeholder = '正在找活动名称…';
  title.maxLength = TITLE_LIMIT;
  title.setAttribute('aria-label', '活动名称');
  const when = document.createElement('div');
  when.className = 'when';
  when.textContent = new Intl.DateTimeFormat('zh-CN', event.timed ? { month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false } : { month: 'long', day: 'numeric', weekday: 'short' }).format(event.start) + (event.timed ? '，一小时' : '，全天');
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'go';
  add.textContent = '加入日历';
  const saved = document.createElement('span');
  saved.className = 'saved';
  saved.setAttribute('role', 'status');
  let suggestion: 'awaiting' | 'user_edited' | 'settled' = 'awaiting';
  title.addEventListener('input', () => { if (suggestion === 'awaiting') suggestion = 'user_edited'; });
  add.addEventListener('click', click => {
    click.stopPropagation();
    const name = title.value.trim() || source.title;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([eventFile(event, name, source)], { type: 'text/calendar' }));
    link.download = `${name.replace(/[\\/:*?"<>|]/g, ' ').trim() || 'event'}.ics`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    saved.textContent = '日程文件已下载，打开它就加进日历';
  });
  element.append(title, when, add, saved);

  return {
    element,
    settle(answer) {
      if (answer === null || suggestion === 'settled') return;
      const useSuggestion = suggestion === 'awaiting';
      if (answer.trim() || !useSuggestion) suggestion = 'settled';
      title.placeholder = '活动名称';
      if (!useSuggestion) return;
      title.value = (answer.split('\n').find(line => line.trim()) ?? '').trim().slice(0, TITLE_LIMIT) || source.title;
    },
  };
}
