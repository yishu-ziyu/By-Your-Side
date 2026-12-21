# 取消与接管模型

根目录 `AGENTS.md`「测试」的专题部分。

- 取消与接管模型入口：`npm run formal -- verify`（10 步有界检查）、`simulate`（固定种子、10000 条随机轨迹）、`negative`（故意丢失接管保护，必须找到反例）、`witness`（确认正常操作可达，不代表活性证明）。模型与日志分别在 `scripts/formal/`、`out/formal/`，不加入默认 CI 门禁。
- 确认发送的模型用同样四种模式，后面加 `send`（如 `npm run formal -- negative send`）：未经确认不发送、不点付款、取消后不派发；`negative` 走删掉派发前复核的旧流程，必须找到反例。
- 取消与接管模型抽象任务身份、操作轮次与页面放行；取消对应 `handleAbort`，放行对应 `executeToolCall`，接管抽象 `ControlGate` 的旧会话阻断与 `WorkerTabControl.manage` 的页面移交；新任务有独立派发动作。迟到结果只重新排队旧轮次操作，不代表已验证所有真实回调。恢复动作假定先核对取消和所有权、丢弃旧排队操作；该假定尚未覆盖真实恢复全过程。`unsafeRestore` 是负对照，不是已复现的产品漏洞。已经派发到浏览器的操作另由真实慢步骤接管用例验证，模型不保证撤销外部效果。
