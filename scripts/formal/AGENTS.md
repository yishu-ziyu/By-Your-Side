# 取消、接管与确认发送模型

- `scripts/formal/` 抽象取消与接管（取消 → `handleAbort`，放行 → `executeToolCall`，接管 → `ControlGate` + `WorkerTabControl.manage`）以及确认发送（`send`：未经确认不发送、不点付款、取消后不派发）；日志输出在 `out/formal/`。
- 模型边界：迟到回调仅覆盖旧轮次重入队，恢复动作假定先核对取消与所有权，`unsafeRestore` 与删掉派发前复核的 `send` 负对照仅用于反例检验；已派发到浏览器的外部效果仍由真实慢步骤接管与发送确认用例验证。
