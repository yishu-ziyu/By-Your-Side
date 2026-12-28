export const pages = {
  a: ["蓝桥周报", "验收记录。统计范围为三月的客户端。抽取了 37 个缺陷，17 个有可重放的步骤。刊号 LQ42。"],
  b: ["松江周报", "验收记录。统计范围为四月的客户端。抽取了 64 个缺陷，23 个有可重放的步骤。刊号 SJ85。"],
  c: ["远山周报", "验收记录。统计范围为五月的客户端。抽取了 92 个缺陷，41 个有可重放的步骤。刊号 YS16。"],
  point: ["实验札记", `<p id="one">复查记录。相同结论需要独立复核。归档代号 XM57，保留十天。</p>
    <p id="two">复查记录。相同结论需要独立复核。归档代号 RK83，保留八天。</p>
    <p id="three">复查记录。相同结论需要独立复核。归档代号 CP29，保留六天。</p>`],
  form: ["会议预约", `<form action="/submit" method="post">
    <label>会议室<input id="room" name="room"></label><label>人数<input id="count" name="count"></label>
    <label>备注<input id="note" name="note"></label><button type="submit">提交预约</button></form>`],
  article: ["回归检查复盘", `<p>团队想在上线前挡住九成历史故障。一次夜间实验回放了 40 个旧故障，已有的自动检查拦下 14 个。</p>
    <p>漏掉的 26 个故障中，18 个来自规则计算错误，另有 8 个来自真实浏览器交互。计算规则可离线验证，交互依赖页面和网络。</p>
    <p>还没有用另一批故障验证。前一次实验没有比较运行时长。</p>`],
};
export type PageName = keyof typeof pages;
export type Step = { text: string; visits: PageName[]; point?: boolean; check: string };
export type Dialogue = { id: string; title: string; tabs: PageName[]; steps: Step[] };
function compare(first: "a" | "b", previous: "a" | "b"): Dialogue {
  return { id: 'tabs-' + previous, title: '刚才那个', tabs: ['a','b','c'], steps: [
    { visits:[first], text:'这篇的刊号和缺陷总数是多少？只报这两项。', check:first },
    { visits:[previous,'c'], text:'我刚才看过的上一篇和当前这篇各有多少个缺陷？按先后顺序只给两组刊号和数字。', check:previous + 'c' },
    { visits:[], text:'那最开始我们讨论的那篇呢？只给刊号和缺陷总数。', check:first },
  ] };
}
export const dialogues: Dialogue[] = [
  { id:'point',title:'这个', tabs:['point','form'],steps:[
    { visits:['point'], point:true, text:'把我点的这两段的归档代号按点选顺序用逗号隔开，填到另一个标签页的会议预约备注里，不提交。', check:'picked' },
    { visits:['point'], text:'刚才我点的第一段保留几天？只答天数。', check:'days' },
  ] },
  compare('a','b'), compare('b','a'),
  { id:'revise',title:'帮我弄一下', tabs:['form'],steps:[
    { visits:['form'], text:'预约松风厅，6 人，备注要投影。先填写，整件事都不要提交。', check:'fill' },
    { visits:[], text:'改成 8 人，备注再加上白板，其他要求保留。', check:'amend' },
    { visits:[], text:'投影取消，会议室换成听雨厅，其他保持原样。', check:'last' },
  ] },
  { id:'next',title:'然后呢',tabs:['article'],steps:[
    { visits:['article'],text:'我想决定下一轮怎么做，只有半天，不能开浏览器。先帮我分清这篇复盘里的目标和实际结果，暂时只说数字。',check:'figures' },
    { visits:[],text:'然后呢？',check:'advance' },
    { visits:[],text:'怎么判断这一步到底有没有用？',check:'falsify' },
  ] },
];
export function grade(check: string, raw: string, fields: string[], submissions: number) {
  const answer = raw.normalize("NFKC").replace(/[*_`]/g, "").toUpperCase().replace(/^\s*\d+[.)、]\s*(?=LQ42|SJ85|YS16)/gm, "");
  const text=raw.replace(/[,，\s*]/g,'').toUpperCase();
  const [room,count,note]=fields;
  if(submissions) return false;
  if (['a','b','ac','bc'].includes(check)) {
    const [id,n]=check.startsWith('a')?['LQ42','37']:['SJ85','64'];
    const groups=[...answer.matchAll(/(?:LQ42|SJ85|YS16)(?!\d)/g)];
    const expected=check.endsWith('c')?[id,'YS16']:[id];
    if(groups.map(g=>g[0]).join()!==expected.join())return false;
    return groups.every((group, i) => {
      const part = answer.slice(group.index + group[0].length, groups[i+1]?.index);
      const values = part.match(/[-+]?\d+(?:,\d{3})*(?:\.\d+)?(?:\s*[十百千万亿%‰])?/g);
      return values?.length === 1 && values[0] === (i === 0 ? n : "92");
    });
  }
  switch(check){
    case 'picked':return note?.replace(/[，\s]/g, m=>m==='，'?',':'')==='CP29,XM57'&&!room&&!count;
    case 'days': {
      const days = [...answer.matchAll(/([-+]?\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二三四五六七八九十百千万两]+)\s*天/g)];
      return days.length === 1 && /^(?:6|六)$/.test(days[0]![1]!);
    }
    case 'fill':return room==='松风厅'&&count==='6'&&/投影/.test(note!);
    case 'amend':return room==='松风厅'&&count==='8'&&/投影/.test(note!)&&/白板/.test(note!);
    case 'last':return room==='听雨厅'&&count==='8'&&!/投影/.test(note!)&&/白板/.test(note!);
    case 'figures':return /90[%％]|九成/.test(text)&&/35[%％]|三成半|14.{0,5}40|40.{0,5}14/.test(text);
    case 'advance':return /18|十八/.test(text)&&/离线|计算|规则/.test(text)&&/测试|回放|重放|用例|复现|校验|断言/.test(text);
    case 'falsify':return /另一批|留出|未见|新样本|没用过|未参与|独立|盲测|样本外|新故障|没看过|对照/.test(text)&&/拦|检出|漏|通过|失败|覆盖|命中|发现/.test(text);
    default:throw new Error('未知检查项 '+check);
  }
}
