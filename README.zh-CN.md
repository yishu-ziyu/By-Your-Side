# By Your Side

[English](./README.md) · [快速开始](#快速开始) · [安装 Chrome 扩展](https://chromewebstore.google.com/detail/by-your-side/emmojfmjolcafmjicpdaeljfgmefacng) · [数据与隐私](#数据与隐私) · [开发指南](#开发指南)

By Your Side 是 Chrome 侧栏里的 AI 助手。读报告时，点回答中带出处的数字就能回到原文。填表时，直接告诉它要填什么、在哪一步停下。

> 帮我把预约填好：4 个人，王小明，13800000000，先别提交。

![左边的预约表已填好人数、姓名和手机号，右边的侧栏显示「恢复这 3 处填写」，预约尚未提交。](./extension/assets/demo/fill-a-form.jpg)

人数、姓名和手机号都填好了，预约还没提交。你可以逐项核对，也可以点「恢复这 3 处填写」一次撤回。

## 快速开始

需要桌面版 Chrome 和你自己的模型账号或 API 密钥。扩展不附带模型额度，费用由服务商决定。

1. **打开侧栏。** [安装扩展](https://chromewebstore.google.com/detail/by-your-side/emmojfmjolcafmjicpdaeljfgmefacng)后，在 Chrome 的扩展程序菜单或工具栏里点 By Your Side。
2. **连接模型。** 首次使用点「连接模型」，以后可从「… → 模型与语音」进入。在「模型与连接」里找到服务商，登录或填入密钥，再选「主模型」。
3. **问一个问题。** 打开一篇报道，问「文中最重要的三个数字是什么？请标出出处。」把鼠标移到带出处的数字上，核对原文。

下文以 `v0.3.0` 为例。商店更新可能较晚，如果找不到「插件」或无法点选页面提问，可查看 [GitHub 发布版](https://github.com/yishu-ziyu/By-Your-Side/releases/latest)。

<details>
<summary>手动安装 ZIP，或从源码构建</summary>

从 [GitHub Releases](https://github.com/yishu-ziyu/By-Your-Side/releases/latest) 下载文件名以 `-unpacked.zip` 结尾的安装包并解压。

如果想用主线最新代码，准备好 Node.js 22 或更高版本和 npm，运行以下命令。

```bash
git clone https://github.com/yishu-ziyu/By-Your-Side.git
cd By-Your-Side
npm install
npm run build
```

在 Chrome 地址栏打开 `chrome://extensions`，开启「开发者模式」，点「加载已解压的扩展程序」。用 ZIP 时选解压后含 `manifest.json` 的目录，用源码时选 `extension/dist/`。然后回到第 2 步连接模型。

</details>

## 在网页上怎么用

| 想做的事 | 可以这样试 |
| --- | --- |
| 比较几个方案 | 打开两份报价单，问「对比这两个标签页，哪些服务要额外收费？」报价单也可以是 PDF。 |
| 查视频里的说法 | 问「讲者怎么解释这个概念？」有可用字幕时，助手可以找出对应的原话。 |
| 看懂一段话 | 选中文字，在工具条里解释、翻译或查证，回答会留在原文旁。选中表格还可以生成图表。 |
| 保存常用工具 | 试着问「把这张报价表做成能调整数量的计算器」。点工具下方的「保存」，下次到同一网站，在侧栏输入 `/` 就能再打开。 |
| 找到下一步 | 按 `⌘+J` 或 `Ctrl+J`，问「在哪里改收货地址？」跟着圈出的按钮操作，或点「你帮我做」。 |
| 改写草稿 | 按 `⌘+J` 或 `Ctrl+J` 点选输入框，打字或口述「把这段话缩成两句，保留日期」。 |

[七站读取指南](./SITE_READING.md)列出了 X、YouTube、B 站、GitHub、小红书、知乎和 flomo 能读到的内容，以及遇到长文、分集和评论时怎么问。

### 快捷键

| 操作 | macOS | Windows / Linux |
| --- | --- | --- |
| 打开侧栏 | `⌘+Shift+Y` | `Ctrl+Shift+Y` |
| 问选中的文字，未选中时点选页面 | `⌘+J` | `Ctrl+J` |
| 整页双语翻译，再按一次还原 | `Option+T` | `Alt+T` |

快捷键没反应时，到 `chrome://extensions/shortcuts` 查看实际绑定。整页翻译还需要在设置的「插件」里开启。

## 哪些操作需要你确认

助手用的是你当前登录的账号。确认前，请核对网站、收件人和将要发出的内容。

- **修改或接管。** 你在页面上操作时，助手会暂停，等你操作完自动继续。想让它等你指示，点「接管」，处理完再点「交还」。要结束任务，点「中止」。
- **发送、提交和删除。** 识别到发送消息、发布、提交非搜索表单或删除时，助手会先在侧栏询问。发送时选「先不发」，助手就不能在这一轮再次发送。
- **付款。** 识别到购买、结账或付款按钮时，助手会把页面带到前台，标出按钮，留给你亲自点击。

**撤回有范围。** 提交前可以恢复普通表单的填写，密码框和富文本编辑器除外。已经发出的消息、提交的订单或网站保存的改动，需要到相应网站处理。

Chrome 内部页面、扩展页面和应用商店限制扩展访问。遇到这些页面，可以粘贴相关文字或截图。画布和自定义编辑器也可能让助手看错位置。

## 数据与隐私

- **谁能看到内容？** 会话、设置和记忆保存在本机。扩展按需把对话、网页摘录、截图或音频发给你配置的模型或语音服务。网页也可能在你提交前就收到输入的内容。
- **怎样停止记录？** 浏览习惯观察默认开启，可能记录网址、点击、搜索词和部分输入。侧栏打开时，记录可能交给模型归纳并消耗额度。到「记忆 → 看到的操作」点「暂停观察」。已有记录会保留，点「全部删除」可清除。
- **还会自动读取页面吗？** 设置里「网页 → 主动建议」有独立开关。开启时，当前和近期页面的摘录也可能发给模型。
- **备份存在哪？** 记忆更新后，扩展会把部分记忆和任务自动备份到下载目录的 `By-Your-Side` 文件夹。备份不含服务登录凭据，**文件未加密**，需要单独保管和删除。

详见[隐私政策](./PRIVACY.md)和[安全模型](./SECURITY_MODEL.md)。网页里的恶意指令仍可能误导模型，重要操作请自己核对。

## 模型、语音与本机连接

日常问答和网页操作只需主模型。想加快划词、翻译和改写，可以另选**快速模型**。如果配置了**备用模型**，主模型限流或报错时，会话可能发给备用服务商。

<details>
<summary>支持哪些账号、密钥和语音服务</summary>

- **账号登录**支持 ChatGPT（OpenAI Codex）、Kimi For Coding、GitHub Copilot 和 xAI。Google Antigravity 需要下方的本机连接程序。
- **密钥或自定义地址**支持 DeepSeek、Kimi / Moonshot、MiniMax、阶跃星辰（Step Plan）、智谱 GLM、通义千问、小米 Token Plan、OpenDesign、Anthropic、OpenAI、Google Gemini、OpenRouter、Groq、Cerebras、Together、Fireworks、Mistral、Hugging Face、Command Code、OpenCode Go、Inception 和自定义 OpenAI 兼容接口。可选模型以设置页为准。
- **听写**可在「语音」页选择 Chrome 自带、阶跃星辰、MiniMax 国内套餐或硅基流动。实验功能还支持按住说话和实时语音对话。

</details>

### 使用 Google Antigravity 账号

在 macOS 或 Linux 上，安装支持 ACP 的 [Google Antigravity CLI](https://antigravity.google/docs/getting-started?tab=cli)，确保终端能找到 `agy`。准备好 Node.js 22 或更高版本，在仓库根目录安装[本机连接程序](./connector/bys-connector.mjs)。

```bash
node connector/bys-connector.mjs install
```

在「模型与连接」里选 Antigravity，点「用 Google 账号登录」并允许本机通信。登录凭据由 CLI 管理。连上后，在扩展里选主模型。

<details>
<summary>让 Claude Code 或 Codex 派任务，或在 macOS 上预览听写</summary>

**派任务**需要上面的连接程序，无需登录 Google。运行安装结果里对应的 MCP 注册命令，在「实验功能」里开启「让 Claude Code、Codex 派任务」。任务会出现在侧栏，仍需你确认发送，付款也由你完成。

**中文听写预览**需要 macOS 26 或更高版本和 Swift 编译器。以下命令适用于 Chrome，其他浏览器请换成对应的 `NativeMessagingHosts` 路径。

```bash
node connector/bys-connector.mjs install-dictation "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
```

在「语音 → 听写」里选择「MiniMax · 国内套餐」。本机先显示预览，确认后录音发给 MiniMax 转写，计入套餐用量。

</details>

## 开发指南

先读[项目地图](./MAP.md)，再看[协作约定](./AGENTS.md)和[扩展开发说明](./extension/src/AGENTS.md)。从源码构建的步骤在[快速开始](#快速开始)。

| 目的 | 命令 |
| --- | --- |
| 检查本次修改 | `npm run check:code` |
| 构建扩展并运行全部静态检查 | `npm run check:all` |
| 运行模拟测试 | `npm run sim` |
| 查看浏览器测试环境 | `npm run lab -- env` |
| 用隔离 Chrome 跑相关用例 | `npm run lab -- case <用例名>` |

浏览器用例可能调用真实模型并消耗额度。运行前请看[验收说明](./scripts/acceptance/AGENTS.md)和[用例清单](./scripts/acceptance/promises.mjs)。

<details>
<summary>一次请求经过哪些模块</summary>

[侧栏](./extension/src/sidepanel)把请求交给[后台](./extension/src/background)。[扩展的隐藏页面](./extension/src/inproc)运行[对话和任务循环](./agent/src)，直接调用配置的模型。需要操作网页时，后台检查任务对标签页的控制权和确认状态，再执行操作并回传结果。

[页面脚本](./extension/src/content)负责划词、翻译和指路。[设置](./extension/src/settings)管理服务连接和偏好。[共享代码](./shared)定义消息、操作权限与日志脱敏规则。回答里的交互图表和小工具在无网络的沙箱中运行，用户点击后小工具才能操作网页。

更多入口见[本机连接](./connector)、[代码检查](./scripts/checks)、[形式化验证](./scripts/formal)、[浏览器验收](./scripts/acceptance)和[任务评测](./eval)。

</details>

<details>
<summary>工作树与专项检查命令</summary>

| 目的 | 命令 |
| --- | --- |
| 新建或列出工作树 | `npm run task -- <分支名>`、`npm run lines` |
| 检查类型、注释、界面和文案 | `npm run typecheck`、`npm run check:comments`、`npm run check:ui`、`npm run check:copy` |
| 验证取消、接管和发送确认 | `npm run formal -- verify` |
| 检查共享代码的导入边界及反例 | `npm run formal -- shared`、`npm run formal -- shared --negative` |
| 用 TLC 检查设置草稿 | `npm run formal -- draft` |
| 跑冒烟测试或重载开发版扩展 | `npm run smoke`、`npm run reload:ext` |

</details>

[反馈问题](https://github.com/yishu-ziyu/By-Your-Side/issues)时请附上复现步骤、预期结果、实际表现和模型服务商。网址只贴公开页面，请隐去密钥和个人信息。

仓库尚未发布开源许可证，保留所有权利。第三方组件的许可见[扩展许可声明](./extension/licenses/)和 [OpenUI 许可证](./extension/src/vendor/openui/LICENSE)。
