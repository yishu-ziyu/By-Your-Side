export interface PromptSkill {
  id: string;
  name: string;
  emoji?: string;
  body: string;
  questions?: string[];
}

export const PROMPT_SKILLS_KEY = "sideagent_prompt_skills";

export const MAX_QUESTIONS = 2;

export const DEFAULT_PROMPT_SKILLS: PromptSkill[] = [
  { id: "default-summary", name: "概括这页", body: "请概括当前页面的要点：先用一句话说结论，再列 3–5 条关键信息。" },
  {
    id: "default-key-data", name: "找出关键数据",
    body: "找出当前页面里的关键数据（数字、日期、价格、指标），整理成表格并说明每条在页面上的出处。重点关注：{1}",
    questions: ["你最关心哪类数据？（可留空）"],
  },
  {
    id: "default-plain", name: "用大白话解释",
    body: "用大白话解释当前页面在讲什么，就当我是{1}。少用术语，必要时打个比方。",
    questions: ["解释给谁听？（例如：完全外行、中学生）"],
  },
];

interface StoredSkill { id?: unknown; name?: unknown; emoji?: unknown; body?: unknown; questions?: unknown }

type StoredItem = StoredSkill | string | number | boolean | null | undefined;

const isString = (v: unknown): v is string => typeof v === "string";

const isStoredList = (v: unknown): v is StoredItem[] => Array.isArray(v);

const isStoredSkill = (item: StoredItem): item is StoredSkill => !!item && typeof item === "object";

function sanitize(raw: StoredItem[]): PromptSkill[] {
  return raw.flatMap((item): PromptSkill[] => {
    if (!isStoredSkill(item)) return [];
    const { id, name, body, emoji } = item;

    if (!isString(id) || !isString(name) || !isString(body)) return [];
    const questions = Array.isArray(item.questions) ? item.questions.filter((q): q is string => isString(q) && q.trim() !== "").slice(0, MAX_QUESTIONS) : [];

    return [{ id, name, body, emoji: isString(emoji) && emoji ? emoji : undefined, questions: questions.length ? questions : undefined }];
  });
}

export function storedPromptSkills(raw: unknown): PromptSkill[] | null {
  return isStoredList(raw) ? sanitize(raw) : null;
}
