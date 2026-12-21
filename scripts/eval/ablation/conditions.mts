import { readFileSync } from "node:fs";
import path from "node:path";

export type ConditionId = "A" | "B" | "C";

export const IN_SCOPE_DOC_PATHS = [
  "AGENTS.md",
  "CLAUDE.md",
  "extension/src/AGENTS.md",
  "extension/src/CLAUDE.md",
  "scripts/acceptance/AGENTS.md",
  "scripts/acceptance/CLAUDE.md",
  "scripts/formal/AGENTS.md",
  "scripts/formal/CLAUDE.md",
  "scripts/maintenance/AGENTS.md",
  "scripts/maintenance/CLAUDE.md",
  "SECURITY_MODEL.md",
] as const;

export const OUT_OF_SCOPE_DOC_PATHS = [
  "DECISIONS.md",
  "PRIVACY.md",
  "README.md",
  "README.zh-CN.md",
] as const;

const CONCISE_AOCI_BLOCK = `<!-- aoci:begin -->
## AOCI 仓库认知

- 仅当当前会话已挂载 \`aoci_*\` MCP 工具时：若尚无有效认知收据（新会话或上下文压缩后），先调用 \`aoci_rules\` 与 \`aoci_overview\`；若当前环境未提供 \`aoci_*\` 工具（如无头流水线或离线沙箱），直接基于源码与检查门禁执行任务，不阻塞开工。
- 挂载了 \`aoci_*\` 工具且受管理对象发生变更时，在达到本次任务最终稳定状态后调用一次 \`aoci_maintain\` 完成对齐；只读任务无需调用。
- 机器结构、判据与专项流程以 \`aoci_rules\`、实时 Guide 与工具 Schema 为唯一权威。
<!-- aoci:end -->`;

export const CONDITION_B_FILES: Record<string, string> = {
  "AGENTS.md": `# AGENTS.md

本项目的专属规则，通用规则见全局 \`~/AGENTS.md\`，这里不重复。\`CLAUDE.md\` 只引用本页。

## 先读哪份

| 要做的事 | 先读 |
| --- | --- |
| 改产品表现（界面、文案、回应与执行、语音、权限） | \`DECISIONS.md\` 对应分组 |
| 设计或改界面、出对比页、改后台请求 | \`extension/src/AGENTS.md\` |
| 审查信任边界、敏感资产或安全分级 | \`SECURITY_MODEL.md\` |
| 跑多机分片、Ego 验收或真实网站评测 | \`scripts/acceptance/AGENTS.md\` |
| 跑交付地图、流水线或爬山判定 | \`scripts/maintenance/AGENTS.md\` |
| 改取消、接管、页面放行模型 | \`scripts/formal/AGENTS.md\` |

## 开工

- 新功能或换方向：先用一句话对齐“用户现在遇到什么 → 做完看到什么”，用户说可以才开工。界面与交互改动优先在隔离工作树里直接改真实代码，装进真实扩展连真实网页和真模型实测并出前后对照实录（不再画脱离真实功能的假数据模拟页）；满意就合并主线并备份更新日常扩展，不满意再直接修改或回退。
- 修 bug、改开发环境：直接做，跑相关检查后合并，关掉对应 issue；通过自动开发流水线执行时沿用其草稿 PR 审阅边界。
- 只在产品取舍、范围实质变化、缺授权时停下来问。抽象选项先用日志或小实验拿到数字，再给一个推荐。
- 一批问题先按共同根因分组，修框架层。issue 里的例子代表一类交互，不是写死的单点功能。
- 复杂故障按序排查：输入是否完整 → 识别与理解 → 判断与查证 → 执行与反馈。每轮先说清假设、小实验、判定指标和预算，一次只改一个变量。超时或没有可评分输出只算实验失败，不能据此判断产品能力。

## 已确认决定

- 2026-12-21：优先考虑性能、效率与产品能力，不在高速迭代阶段用前置防御性审批（如小模型语义裁判、固定放行白名单或保守说教）束缚核心能力；页内可逆操作（如页面翻译）直接执行并靠一键还原兜底，仅对发送、提交、删除、付款等不可逆高风险动作保留用户确认。
- 2026-10-30：用户是决策者，代理是执行者。工程路径和复杂度由代理自己定；需要用户决定时，只给一个干净的决策和理由。

## 验证与运行判断

- 代码门禁（架构边界、注释、样式/动效 Token、界面用词、目录卫生、复杂度、类型与构建）由 \`npm run check:all\`（日常 \`npm run check:code\`）强制执行；带计时器、解析与状态迁移的纯逻辑用假时钟或固定种子写同目录 \`*.sim.ts\`（\`npm run sim\`），真实出声、点击与扩展路径用隔离无头 Chrome 跑 \`npm run lab\`。
- 有确凿宿主事实时才用宿主规则代替模型（如播放器字幕清单为空）；无确凿事实时不靠提示词硬塞规则或盲目强制续做。
- 修 bug 的用例须先在修复前败在预期断言上，再上修复跑通；修复与既有验收断言不在同一提交里同改；不稳用例查根因，不靠加等待或重跑掩盖。
- 按改动挑验法：面板记录/消息 → 重开侧栏重放；会话/连接 → 双窗口同开侧栏；确认发送/接管 → 助手等待用户时；样式/动效 → 减弱动态效果 + 深色模式 + 无障碍焦点；回答渲染 → 模型输出内嵌 HTML。
- 默认测试模型为 \`openai-codex/gpt-6-luna\`；StepFun 只走 Step Plan（实时语音除外）；OpenAI 只走 ChatGPT 登录，不用 API key。
- 本地主线领先远端开工作树时用 \`npm run task -- <分支> --base=<完整提交>\`；隔离无头验收并发不超过 4 个；定稿合并后备份并更新日常扩展（只留最新 1 份备份）。

## 汇报

- 用户提的问题先用一句用户体验的话定义清楚（例如“太慢，用户要等”），再讨论检查方法。
- 默认用三行以内的产品语言说结果，不写 PR 号、文件名和技术术语。开始一步先说做什么，做完说结果。不提几点了，不用“回执”这个词。
- 界面和动效的改动带改动前后的截图或录屏，放在对话里直接看。

## 子代理

- 默认主会话自己做，设计和视觉改版也是。只交出去后台并行的独立工作和用户要求的审查；长评测不放进子代理。
- 一个任务只做一件事、约 15 分钟能做完。任务单按“目标 / 交回什么 / 不能做什么 / -- / 背景”写，写明改哪个文件哪一处、跑哪条检查。同时写代码的最多 3 个。
- 审查任务核查隐私、提示注入、子代理行为不变与缓存；先审查、修完再测量。

${CONCISE_AOCI_BLOCK}
`,
  "CLAUDE.md": "@AGENTS.md\n",
  "extension/src/AGENTS.md": `# 界面与扩展

- 当前设计只以最新源码和真扩展为准，\`out/\` 历史截图不作依据。AI 交互逐项核对开始、过程、核对、纠正、故障：出错时让用户带着原任务继续，不用堆叠确认代替修问题。
- 交互参考一线产品（ChatGPT Agent、Claude for Chrome、Gemini、Comet）并说明出处；原件对照：对话流看 assistant-ui，菜单看 cmdk，划词与批注卡看 Gloss（margin-answer-reader），卡片看 shadcn/ui，档位看 Geist，提示看 Sonner，抽屉看 Vaul。
- 用户的口味：同一件事只说一次，留能动手的那一处；不加次要标签和说明，让布局说话；网页浮层用纸色，不用黑块；三项以内的设置直接摆出来；已有手势不加常驻提示文字；控件支持键盘焦点与减弱动态效果，可交互按钮不放进 \`aria-hidden="true"\` 容器。
- 给用户看之前用 \`npm run gallery\` 对照原件；只有需要用户拍板或看前后差异时才开结果页（左现况截图、右改后实测，不做文字卡片）。
- 后台请求：本机代理下 Chrome 可能把连接地址空间标为 \`unknown\`，不能当作已核实的公网放行，须走每会话每站点确认或对保留域/\`direct\` 已验证主机直接失败关闭。
`,
  "extension/src/CLAUDE.md": "@AGENTS.md\n",
  "scripts/acceptance/AGENTS.md": `# 真实路径验收与评测

- 用 Ego 测试时，读完结果当场用 \`Target.closeTarget\` 逐页关闭自建任务空间（\`finish()\` 关不掉）；自建空间名以 \`bys\` 开头。
- 真实网站全量评测复用预构建目录 \`SIDEAGENT_ACCEPTANCE_DIST\`，全量前先跑 1 个任务试跑。
- 多机分片（\`npm run accept:shard\`）：离线或中途超时的节点记为 \`not-run\`，绝不算通过；动节点前核对 \`scripts/acceptance/nodes.mts\` 与 \`npm run nodes\`。Linux 无界面环境设 \`EGO_ACCEPTANCE_CHROME=/usr/local/bin/chrome-for-testing\` 并加 \`--headless\`。
`,
  "scripts/acceptance/CLAUDE.md": "@AGENTS.md\n",
  "scripts/formal/AGENTS.md": `# 取消与接管模型

- \`scripts/formal/\` 抽象任务身份、轮次令牌与页面放行（取消 → \`handleAbort\`，放行 → \`executeToolCall\`，接管 → \`ControlGate\` + \`WorkerTabControl.manage\`）；结果写入 \`out/formal/\`。
- 模型边界：迟到回调仅覆盖旧轮次重入队，恢复动作假定先核对取消与所有权，\`unsafeRestore\` 仅为负对照；已派发到浏览器的外部副作用仍须由真实慢步骤接管端到端用例验证。
`,
  "scripts/formal/CLAUDE.md": "@AGENTS.md\n",
  "scripts/maintenance/AGENTS.md": `# 流水线与交付工具

- \`dev:flow\`：新功能、外部来源与产品取舍必须标为待决策，经用户确认后才批准执行；执行 Agent 改过的构建与测试只在隔离临时 CI 机器运行，不借本机权限跑不可信代码，也不把 \`out/dev-pipeline/\` 私有日志上传到 GitHub。
- \`refresh-ci\` 仅在候选代码未变、任务基线未变且 PR 仍为草稿时用于验收控制器自身修复后的重绑，不靠重复提交凑通过。
- \`dev:atlas\`（固定 \`http://127.0.0.1:43187/\`）只展示校验后的本轮版本媒体，不暴露私有日志，不设开机自启。
- \`climb\`（规则见 \`scripts/maintenance/climb-rules.mts\`）：通过才合并安装，证据不足保留现版，禁止追加样本凑通过。
`,
  "scripts/maintenance/CLAUDE.md": "@AGENTS.md\n",
  "SECURITY_MODEL.md": `# By-Your-Side Security Model

## Trust Boundaries & Untrusted Inputs
Manifest V3 Chrome extension running in the user's signed-in browser (privileged Service Worker + Offscreen Agent runtime; no hosted backend). All visited webpage DOM/text/media, attachments, model outputs/tool args, network responses/redirects, generated sandbox UI code, and imported backups are **untrusted input**.

## Stable Finding Components
Tag security findings with one \`Component\` (specific \`ProviderAuth\` / \`LocalData\` files take precedence over broad runtime paths):
- \`BrowserHost\`: \`extension/src/background/**\`, \`shared/control.ts\`, \`shared/effect-policy.ts\`, \`shared/request-confirm.ts\`
- \`AgentRuntime\`: \`agent/src/**\`, \`extension/src/inproc/**\` (except \`ProviderAuth\`/\`LocalData\`), \`shared/protocol.ts\`
- \`WebSurface\`: \`extension/src/content/**\`, \`content_scripts\` in \`extension/manifest.json\`
- \`PanelSandbox\`: \`extension/src/sidepanel/**\`, \`extension/*sandbox.html\`, \`extension/mini-app.html\`, \`extension/answer-ui.html\`
- \`ProviderAuth\`: \`extension/src/settings/**\`, \`extension/src/shared/connections.ts\`, \`extension/src/inproc/{shared,model-runtime,provider-gate,codex-catalog,antigravity}.ts\`, \`extension/src/inproc/voice/**\`, \`agent/src/realtime-voice*\`
- \`LocalData\`: \`agent/src/{memory-*,*persistence}.ts\`, \`extension/src/inproc/*{idb,storage,opfs}*.ts\`, \`extension/src/{shared,background}/memory-backup.ts\`, \`extension/src/shared/trace-store.ts\`, \`shared/trace-sanitize.ts\`
- \`BuildOps\`: \`package*.json\`, \`*/package.json\`, \`scripts/**\`, \`eval/**\`, \`.github/**\`

## Assets, Attacker Scope & Severity Policy
- Equal protection across all assets: provider API keys/OAuth tokens, signed-in site authority & private page data, consequential user actions (messages/submissions/payments), conversations, memory, backups, audio, and diagnostic exports.
- Zero attacker exclusions and zero accepted-risk waivers (local OS/profile actors and hostile extensions retain their precondition assessments). In-answer mini-tools must read-only until an explicit user click.
- Retain scanner severities unless an explicit owner-provided fact justifies adjustment; never downgrade based on inferred deployment or defense-in-depth prompt rules.
`,
};

export const CONDITION_C_FILES: Record<string, string | null> = {
  "AGENTS.md": `# AGENTS.md

本项目的专属规则，通用规则见全局 \`~/AGENTS.md\`，这里不重复。\`CLAUDE.md\` 只引用本页。

## 开工

- 新功能或换方向：先用一句话对齐“用户现在遇到什么 → 做完看到什么”，用户说可以才开工。满意就合并主线并备份更新日常扩展。
- 修 bug、改开发环境：直接做，跑相关检查后合并，关掉对应 issue。
- 只在产品取舍、范围实质变化、缺授权时停下来问。

## 已确认决定

- 2026-12-21：优先考虑性能、效率与产品能力；页内可逆操作直接执行并靠一键还原兜底，仅对发送、提交、删除、付款等不可逆高风险动作保留用户确认。
- 2026-10-30：用户是决策者，代理是执行者。需要用户决定时，只给一个干净的决策和理由。

## 验证

- 提交前运行 \`npm run check:all\` 与 \`npm run sim\`；真实浏览器路径用 \`npm run lab\`。

## 汇报

- 用户提的问题先用一句用户体验的话定义清楚，再讨论检查方法。
- 默认用三行以内的产品语言说结果，不写 PR 号、文件名和技术术语。开始一步先说做什么，做完说结果。不提几点了，不用“回执”这个词。
- 界面和动效的改动带改动前后的截图或录屏，放在对话里直接看。

${CONCISE_AOCI_BLOCK}
`,
  "CLAUDE.md": "@AGENTS.md\n",
  "extension/src/AGENTS.md": null,
  "extension/src/CLAUDE.md": null,
  "scripts/acceptance/AGENTS.md": null,
  "scripts/acceptance/CLAUDE.md": null,
  "scripts/formal/AGENTS.md": null,
  "scripts/formal/CLAUDE.md": null,
  "scripts/maintenance/AGENTS.md": null,
  "scripts/maintenance/CLAUDE.md": null,
  "SECURITY_MODEL.md": null,
};

export function conditionDocsFor(repoRoot: string, condition: ConditionId): Record<string, string | null> {
  if (condition === "A") {
    return Object.fromEntries(
      IN_SCOPE_DOC_PATHS.map((rel) => [rel, readFileSync(path.join(repoRoot, rel), "utf8")]),
    );
  }
  if (condition === "B") {
    return { ...CONDITION_B_FILES };
  }
  return { ...CONDITION_C_FILES };
}

export function conditionByteCount(docs: Record<string, string | null>): number {
  let total = 0;
  for (const content of Object.values(docs)) {
    if (typeof content === "string") total += Buffer.byteLength(content, "utf8");
  }
  return total;
}
