# 真实路径验收与评测

根目录 `AGENTS.md`「测试」的专题部分。用例怎么写、怎么算通过、改了什么验什么，看根目录那一节。

## 评测与验收环境

- 用 Ego 测试时，读完结果当场关掉自己开的任务空间：`finish()` 关不掉，用 `Target.closeTarget` 逐页关；脚本建空间时名字以 `bys` 开头。
- 真实网站评测用预先构建好的一份扩展（`SIDEAGENT_ACCEPTANCE_DIST`），全量前先用 1 个任务试跑。
- 侧栏验收启动时同时等 `#conversation-new` 和 `#send-btn` 可用；发送按钮可用不代表会话和连接已经就绪。

### 多机分片

- 全量验收用 `npm run accept:shard` 分到本机、阿里云、grokbox、Devin 并行跑，汇总写进 `out/acceptance/real-path/shard-*.json`。已知不在线的节点用 `--skip=<名字>` 跳过；中途连不上或超时的节点，其用例记未跑，不算通过。
- 动节点前先读 `cloud-nodes` 技能并跑 `npm run nodes`，有新坑当场改技能。节点表在 `scripts/acceptance/nodes.mts`。Cursor 云端代理的 Linux 环境跑用例前设 `EGO_ACCEPTANCE_CHROME=/usr/local/bin/chrome-for-testing` 并加 `--headless`。
