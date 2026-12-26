# 项目地图与词表

给第一次接手的人：先看懂一句话怎么走完全程，再查词。产品规则见 `DECISIONS.md`，做事规矩见 `AGENTS.md`，信任边界见 `SECURITY_MODEL.md`。

## 一句话怎么走完全程

```mermaid
flowchart TD
  A[侧栏 sidepanel] --> B[后台 background]
  B --> C[对话调度 agent]
  C --> D[任务执行 agent]
  D --> E[模型]
```

1. `extension/src/sidepanel/main.ts`：收下输入，显示过程和回答。
2. `extension/src/background/index.ts`：转发消息；助手要读写网页时，也由这里核对归属、确认和付款限制后执行。
3. `agent/src/conversation-manager.ts`：决定这句话是新任务、补充还是控制，管理排队和多个对话。
4. `agent/src/session.ts`：执行一轮任务，管理提示词、工具和回答；答完后交给下面的“答后核对”。
5. `agent/src/durable-loop.ts`：真正的“调模型 → 用工具 → 再调模型”循环，重启后能接着跑。

第 3 到 5 步运行在扩展的隐藏页面里（`extension/src/inproc/`），没有服务器，也没有要另外启动的本机程序。网页里的划词、光标和浮层在 `extension/src/content/`。几边共用的消息格式在 `shared/protocol.ts`。

## 站点按需读取

[七站读取指南](./SITE_READING.md)按页面列出首读内容、补读方式和实测取舍。排查一次读取时，沿下面三步看。

1. **这次有没有用站点索引？** [会话入口](./agent/src/session.ts) 的 `readInitialPage` 检查提问方式、标签页和网址。条件不符或索引不可用时沿用通用读页流程。
2. **模型第一轮看到了什么？** [站点视图](./shared/site-views.ts) 和[列表与详情视图](./shared/site-collections.ts) 识别页面、裁剪预览。[后台读页](./extension/src/background/exec/page-text.ts) 调用[各站提取器](./extension/src/background/exec/site-fetchers/)核对当前对象。网页上可见的内容可能超出首读范围。
3. **还缺什么证据？** [站点方法清单](./shared/site-methods.ts) 按页面提供可用方法、参数和验证条件。模型经 [`browser.siteMethod`](./agent/src/browser-program.ts) 调用[对应方法](./agent/src/site-methods.ts)。检查返回的来源和覆盖范围，分清只读、搜索跳转和写入。

扩展到新站点时，先用常见问题找出能直接回答的最小信息，再用靠后的目录项、长正文和未加载的评论检查是否会漏读或误判。比较时保留通用读页作为对照，同时看回答正确性、首读字符、后续调用次数和整题用量。

## 答后核对

助手答完，先核对有没有做完、说得对不对，再决定收尾还是让它补一次。从 `agent/src/answer-check.ts` 读起。

| 文件（`agent/src/`） | 管什么 |
| --- | --- |
| `answer-check.ts` | 主流程：读网页 → 判断 → 收尾或重答 |
| `answer-gate.ts` | 核对期间留住回答，决定什么时候放给用户；重答失败时把原回答还回来 |
| `goal-check.ts` | 让模型判断“做完没有” |
| `goal-recheck.ts` | 模型说没做完时，重读网页再判断一次 |
| `fact-review.ts` | 收尾后检查说法和读到的内容是否矛盾，把更正补进回答 |
| `continue-policy.ts` | 最多补几次、什么情况不再补 |
| `goal-ledger.ts` | 记着这一轮读过什么、做过什么，作为核对依据 |
| `goal-check-log.ts` | 写诊断记录 |
| `answer-check-host.ts` | 核对需要“任务执行”提供的全部东西，都列在这里 |

## 容易混的词

| 词 | 指什么 |
| --- | --- |
| `conversation` | 用户在列表里看到的一个对话 |
| `session` | 对话里的执行者。现在每个对话只有一个，编号固定为 `main`；登录态、语音连接里的 session 是另一回事 |
| `run` | 助手从开始干活到停下的一轮，编号是 `runId` |
| `request` | 用户的一次请求，编号用来防止重复执行 |
| `epoch` / `generation` | 停止或接管后加一，让迟到的旧操作失效 |
| `lead` / `worker` / `team` | 旧的多助手设计留下的词。现在不会产生 worker；`team` 只负责暂停、归你、交还这几个状态 |
| `delivery` | 给用户看的一段话：`ack` 是先应一声，`finding` 是中途发现，`reply` 是正式回答 |
| `receipt` | 一次请求被接受、排队或拒绝的结果 |
| `reading` | 网页上的划词问答，不是助手读取网页 |
| `page-point` / `page-pick` | 前者是指着网页直接说；后者是从网页选内容放进侧栏输入框 |
| `page-assist` | 原页标重点、分步引导、整理页面 |
| `nudge` | 页面右下角的主动建议 |
| `plugin` | 用户能开关的一项能力，登记在 `shared/plugins.ts`；关掉后入口和工具一起收起。官方的现在只有「翻译」，整页翻译的做法在 `agent/src/page-translator.ts`；用户存下的几种做法各存各处，由 `extension/src/shared/own-plugins.ts` 列在一起 |
| `experience` | 某个网站上「哪里走不通、怎么走通」的提醒，用户点过留下才用；提炼和使用在 `agent/src/site-experience.ts`，存法在 `shared/site-experience.ts`。`shared/memory.ts` 里的 `experience` 字段是更早的设计，只读旧数据 |
| `marginalia` | 侧栏里跟随阅读位置的边注 |
| `inproc` | 上面说的隐藏页面；名字来自“不另开进程” |
| `sideagent` / `bys` | 都是 By Your Side 的旧名或简称 |

## “任务”的五份数据

同一件事在五处各存一份，用途不同。状态词都定义在 `shared/task-state.ts`，几份之间怎么换算也只写在那里；要加状态或改换算，只改这一处。

| 数据 | 用途 | 位置 | 用户停下 | 出错 |
| --- | --- | --- | --- | --- |
| `TaskProgressSnapshot` | 正在跑的这一轮 | `shared/voice.ts` | `cancelled` | `failed` |
| `TaskView` | 给界面看的摘要，由上一份算出 | `shared/task-view.ts` | `cancelled` | `failed` |
| `TaskRecord` | 跨对话的任务目录 | `shared/task-record.ts` | `cancelled` | `failed` |
| `QueuedTask` | 排队等着跑的任务 | `agent/src/task-queue.ts` | `cancelled` | `failed` |
| `TaskHistoryEntry` | 做完后留给记忆用的结果 | `shared/task-history.ts` | `stopped` | `error` |

- `idle` 只说明这一轮停下来了，不等于做完；做没做完看答后核对和未完成项。
- 最后一份是“结果”，不是“状态”。它的词写在用户的记忆和导出的备份里，还参与记忆去重，所以保留原词。
- 对话存档里仍写旧词 `aborted` / `error`，读写时由 `fromStoredState` / `toStoredState` 换算。不要改存档里的词，否则退回旧版时对话会打不开。
- 给用户看的文字统一说“中止”。

任务进度和回答的格式写在 `shared/voice.ts` 是历史原因，打字聊天也用它们。

## 不知道就会踩的坑

- **打包会换代码**：`extension/build.mjs` 的 `browserSwaps` 会把 `agent/` 里的 `run-trace.ts`、`ws` 和 `node:*` 换成 `extension/src/inproc/shims/` 里的版本。扩展里没有本机文件，`node:fs` 一调用就报错。
- **看着像全局，其实不是**：`extension/src/background/index.ts` 的 `createConversationController` 有两千多行，里面没有缩进；每个对话各有一份这些变量。
- **旧名字不能随便改**：存储键、`sideagent-*` 记录名和旧动作名（如 `worker_tabs`）还在用户已存的数据里。改名要继续认得旧名。
- **注释只留原因**：普通注释会被检查拦下，只允许 `WHY:` 和 `SAFETY:`。
