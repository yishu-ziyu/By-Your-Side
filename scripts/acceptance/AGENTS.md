# 真实路径验收与评测

- 用 Ego 测试时，读完结果当场用 `Target.closeTarget` 逐页关闭自建任务空间（`finish()` 关不掉）；脚本建空间时名字以 `bys` 开头。
- 真实网站评测复用预构建目录 `SIDEAGENT_ACCEPTANCE_DIST`，全量前先跑 1 个任务试跑。
- 多机分片（`npm run accept:shard`）：离线或中途超时的节点记为未跑，不算通过；动节点前读 `cloud-nodes` 技能并核对 `scripts/acceptance/nodes.mts` 与 `npm run nodes`。Linux 无界面环境设 `EGO_ACCEPTANCE_CHROME=/usr/local/bin/chrome-for-testing` 并加 `--headless`。
