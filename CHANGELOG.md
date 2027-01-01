# 变更记录

按 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 组织，版本号走 SemVer。
每条都写「为什么」而不只是「改了什么」—— 这个插件的坑大多来自 DSH 宿主的隐式约定，
不记下来下次还会踩。

## [0.8.2] - 2027-01-01

一句话：**DSH 0.4.0 适配修复** —— 补上 0.4.0 新增的三类合法消息，修掉工具白名单在 0.4.0 上只能缩不能扩的缺陷。

### 修复

- 注入消息白名单 `INTERACTIVE_MESSAGE_KINDS` 增补 `user-question-reply`、`schedule`、`session-auto-resume`，移除 0.4.0 已不存在的 `dsh-rewind`。此前本地路由下：`ask_user_question` 的回答进不了会话，定时任务触发被丢弃，崩溃/重启后的自动续跑静默失效。
- 工具白名单扩项失效：0.4.0 的 `tools.getAll(agent)` 返回受限后的视图，`plan()` 先枚举再比签名会认为「没变化」直接返回，面板里新勾选的工具永远进不来（只有切云端、关裁剪或清空 keep 释放限制才恢复）。现在 `plan()` 先把「释放旧限制 → 在未受限视图上枚举 → 重装」整体放进 `mutating` 临界区，缩、扩、不变都会重装，签名只用于日志去抖；`tools/change` 在临界区内忽略插件自身 `restrict()/off()` 打出的回声，临界区外（第三方注册/注销工具）照常重算，避免经 pending 补算无限嵌套。
- 回归测试：`test/compat.mjs` 新增第 7 节，用有状态 tools 注册表模拟 0.4.0「`getAll` 返回受限视图 + `restrict`/`off` 同步触发 `tools/change`」，覆盖初始装载、扩项、缩项、再扩项；`test/route-override.mjs` 把三类新消息钉进本地路由期望。`npm run verify` 1690 ✓ / 0 ✗。

### 兼容

- 运行宿主 DSH 0.4.0-rc.2：启动自检、面板路由、云端 provider 原样放行实机通过；`engines.dsh` 不变（`>=0.1.7-rc.1`，宿主兼容检查带 `includePrerelease`）。0.2.2 / 0.3.0 路径未改动。
- 已知缺口：本地路由裁剪在 0.4.0 宿主上尚无实跑记录，本轮验证为模拟宿主回归；真实本地 provider 实跑待补。

## [0.8.1] - 2026-12-29

一句话：**本地模型的思考开关普适化** —— 不再给某一个 Qwen 模型手写，插件生成的所有本地模型统一公布 `Off / High`，模板的 `enable_thinking` 随推理等级动态取值。

### 普适的二元思考映射

- `buildProfile`、模型追加/对齐、`buildImportProfile` 生成的模型统一写 `reasoningEfforts: { off: null, high: 'high' }`，替换旧的 `off + low` 占位。本地模型模板的实际粒度是二元开关，开启后默认行为就是 high，不再编造 low / medium 等不存在的粒度。
- 默认 `compat` 从写死的 `enable_thinking: false` 改为 `{$var: 'thinking.enabled'}`。pi-ai 的 chat-template dispatcher 会按当前推理等级把它解析为布尔值：选 Off 发 false，选 High 发 true。原来的静态值让右下角菜单选什么都关着思考。
- 导入/采用面板的勾选项改为「默认开启思考（右下角仍可切 Off / High）」：勾选时写入 provider 级 `reasoning: high` 作为默认档，同时保留两档；不勾时默认 Off。`provision.chatTemplateKwargs: null` 仍保留为显式退出动态注入的高级口。
- 新增 `upgradeThinkingProfile()` 纯函数与一次性启动/真实请求迁移：只处理本地路由命中、`api: openai-completions`、且是旧插件生成形状（chat-template + 布尔 `enable_thinking`，或 `off + low` 占位）的配置，自动升级为动态变量 + Off/High。用户手调的更细档位、`reasoningEfforts: false` 的非思考模型、没有二元 dispatch 的普通 openai 格式、云端 provider 均不碰；测试覆盖不原地改入参、幂等与旧 true 的默认 High 语义。
- 边界说明：该映射要求模型模板支持运行时 `enable_thinking`（Qwen3 / Qwen3.5 及多数 llama.cpp、vLLM、LM Studio 模板）；永远思考或完全不思考的模型模板会忽略该变量，后者可用 `reasoningEfforts: false` 隐藏推理菜单。

### 测试

- `test/provision.mjs` 新增动态变量、Off/High、迁移幂等、保留更细档位、不碰 opt-out / openai 默认格式 / qwen 原生二元格式等回归。
- `test/panel.mjs`、`test/panel-host.mjs` 更新导入/采用的默认档断言；`npm run verify` 全量通过。

## [0.8.0] - 2026-12-28

一句话：**本地模型只看见该看见的** —— 系统提示默认只剩 light-inject，工具广告面只发白名单，背景上下文默认只放行时间与运行环境；同时修掉「面板说裁了、写进会话的系统消息还是全文」的假裁剪。

### 极简本地暴露面（默认行为变更）

- 新增 `minimalPrompt`，默认 `true`。本地 provider 的系统提示只保留 light-inject 注入段；`harness:identity`、`tool:*` 说明、`runtime-facts`、技能/插件说明以及 `assembly.contexts` 全部不发给模型。需要 DSH 原生说明时设 `minimalPrompt: false`。
- 非本地的显式 `routeOverrides`（例如豆包）没有写 `minimalPrompt` 时维持原行为，不会被极简默认误伤；普通云端 provider 仍原样放行。
- 最终 `tools` 广告面在接管层再按 `keep` 过滤一次。实测桌面 preset 的 scoped 工具 `cua_run_code` 不在 `keep` 里却能绕过 `tools.restrict` 漏进请求头；现在只广告白名单命中的工具（命中为空时原样放行，避免配置写错导致工具面被清空）。
- README 更新推荐的本机精简集：`bash`、`pwsh`、`read`、`write`、`edit`、`glob`、`grep`、`job_output`、`job_list`、`job_kill`。

### 自动注入上下文白名单

- 新增 `keepInjectedKinds`，默认 `['time-context', 'runtime-context']`。本地 provider 下 `AGENTS.md`、技能目录、记忆快照/召回、调试插件观察、心跳等第三方或未知 `source.kind` 不再写入会话、不再发给模型；`['*']` 可完全退出白名单。
- 真实用户输入、技能调用、审批/回退、agent 通信、子代理回报以及 `notice` / `relay` 事件通知始终保留 —— 它们是运行协议，裁掉会直接坏功能。
- `routeOverrides[provider].keepInjectedKinds` 可按 provider 覆盖；非本地显式 override 只有自己写了这个字段才启用。旧会话里已经写入的历史注入不追溯删除。

### 修复

- **持久化系统消息假裁剪**：旧实现只改装配返回值 `sections`，宿主写进会话的 `system/message` 仍取瀑布前的 `systemUpdates`，出现日志写 `39139→5151`、落盘却是完整 19 块的情况。现在按段名同步改写 `systemUpdates`（被删的段记空串撤回，被改的段换正文），并覆盖无完整段、非 complete 的普通删段路径。
- 瀑布层做出的改写 / 新增决定通过短 TTL 的 pending 记录交给最外层接管，避免两层 waterfall / takeover 各算一遍或漏掉。
- 面板 `flags` 增加 `minimalPrompt`，状态带显示「极简提示开/关」；高级配置新增复选框（带 `name` / `aria-label`），默认值、回显、保存三处同步。

### 测试

- `test/complete.mjs`：新增 scoped 工具广告面过滤回归；无完整段场景验证系统消息只剩轻量正文，不再保留旧身份段。
- `test/hostnames.mjs`：覆盖极简默认全丢，以及 `minimalPrompt: false` 时旧的按名单选择性裁剪仍可用。
- `test/route-override.mjs`：覆盖默认白名单、第三方/未知 kind 丢弃、交互消息保留、provider 覆盖替换、`['*']` 退出、云端与非本地 override 不受影响。
- `test/selfcheck.mjs`、`test/client.mjs`：覆盖只留注入段与 `assembly.contexts` 清空；面板渲染徽章、开关勾选/关闭态。
- `npm run verify` 全量通过。

## [0.7.1] - 2026-12-25

全流程复审后的修复版：不新增功能，集中修补导入/采用/对齐/预检链路里会静默做错事的接缝。

### 导入与采用

- 重复导入已存在的模型并勾选覆盖时，使用追加后的完整 profile 写回；旧逻辑落到单模型 profile，会把同一后端其它模型全部覆盖掉。
- `import` 显式传入的 `contextWindow` / `maxTokens` 在追加与新建两条路径都优先于探测值；`guessedContext` 的兜底窗口不再固化进用户配置。
- `settings` 写入未成功（服务不可用 / 缺少 `llm-pi-ai` 条目）时立即返回失败，不再继续试跑并回 `ok:true`；只有「已存在未覆盖」保持幂等成功，且只有真正写入才清理旧 `compat`。
- 显式 provider id 只有在 id 与端点都相同才追加到已有条目；同 id 换端点时会写入新的 baseURL/profile。

### 试跑、预检与面板

- `smokeTest` 首轮带 `chat_template_kwargs` 被以 400/422 拒绝时，改用 `reasoning_effort: 'none'` 重试，不再把「参数不认」误报成模型失败。
- 模型列表的 KV 预检固定按实际启动默认上下文 `DEFAULT_LOCAL_CONTEXT = 65536` 计算，不再用 GGUF 自带训练窗口（如 262144/1048576）把 KV 高估 4–16 倍；模型元数据中的窗口只用于展示。
- 面板的本地判定、点灯过滤、重复组统计与真实裁剪统一走 `isLocalRoute`（`routes` / `routeOverrides` / `autoDetectBaseURL` / 动态路由）。
- 客户端导入失败时检查业务 `result.ok`，展示后端错误/可用模型，不再显示「试跑失败（配置已保存）」的误导文案。

### 测试

- `test/panel.mjs` 新增 guessed 窗口、400 回退、状态 `isLocal` 回调回归。
- `test/panel-host.mjs` 新增按 65536 上下文算 KV 的 262k GGUF fixture，以及导入全链路（覆盖不冲刷旧模型、显式窗口、换端点、settings 缺失）和面板本地判定一致性回归。
- `npm run verify` 全量通过。

## [0.7.0] - 2026-12-24

一句话：**默认只认回环、对账默认只报告、提示词只点名真实存在的工具** —— 三个默认值变了，因为「别人装上之后被静默改坏」比「少省一点」严重得多。

这一版按「插件不只我们自己用」重新过了一遍默认值。下面四条在旧版都是**静默**发生的：不报错、不警告，只是行为和自己以为的不一样。

### 1. 私网 / 局域网不再默认算本地（需要 `detectPrivateNetworks: true`）

- 旧判据把任意 RFC1918 私网、`.local` / `.internal` 后缀、以及**任何单标签主机名**（`litellm-gateway`、`anthropic-proxy`、Docker/K8s 服务名）都当本地。后果不是「没裁到」，而是把别人家的云端网关当成小模型：工具被砍到 15 个、整份系统提示词换成一页纸，请求直接毁掉。
- 误裁毁请求，漏裁只损失收益，所以默认值取保守的那一边。
- 分两层：**恒真**＝`localhost` / `127.0.0.0/8` / `::1` / `::` / `host.docker.internal` / `*.localhost`；**需要开关**＝`10/8`、`192.168/16`、`172.16–31/12`、`100.64/10`（CGNAT）、`fc00::/7`、`fe80::/10`、`.local` / `.internal`、单标签名。`169.254/16`（APIPA）永不参与。
- 面板口径与路由口径用同一个开关。原来 `buildPanelStatus` 单独按 `looksLocalHost` 判断，会出现「面板说本地、路由按云端放行」。
- 已经在用局域网后端的用户：把 `detectPrivateNetworks: true` 打开，或把这些 provider 写进 `routes`。

### 2. 启动对账默认只报告，不写配置

- 旧版 `reconcileQuietly()` 写死 `reconcilePanel({ apply: true })`：探测到「已有本地 provider」就自动把手写 provider 的 `models` 改掉，全不可用时直接 `unregisterProvider`。和 README 里「不改你已经写好的 provider 配置」是矛盾的。
- 现在默认只记一行日志（`启动对账（只报告，没写）：…`）并在状态下说清「哪几条跟后端对不上」，配置一个字节不动。要恢复自动清理，显式设 `provision.reconcileApply: true`；`provision.reconcile: false` 连报告都关掉。

### 3. `enabled: false` 真的什么都不做

- `runProvisionOnce` 的早退条件补上 `!enabled()`：关掉插件后，启动与 `agent/created` 都不再探测端口、不再写 `llm-pi-ai`、不再走「已有本地 provider」分支触发对账。
- `provisionState` 在关掉时直接落在 `disabled`，面板徽章是 muted，不再显示「探测中」。

### 4. 轻量提示词只点名当前 agent 真的有的工具

- `defaultInject` 原来按**配置里的 `keep`** 渲染，会写出当前 agent 根本没有的工具（`working_directory` 在任何官方包里都不存在；`bash` / `pwsh` 在单平台下只有一个）。模型照着调必然失败，表现出来是「这个模型很笨」。
- 现在按 `visibleNames(agent) ∩ keep` 渲染；拿不到可见集（还没注册工具、或宿主不给）才退回 `keep`。白名单本身不变 —— `tools.restrict` 一直是按实际可见名求交集的，不会授予不存在的工具。

### 数据目录跟随 `DSH_HOME`

- `LIGHT_INJECT_PATH` / `LOG_PATH` 原来写死 `homedir()/.dsh/local-llm`。用 `DSH_HOME` 做隔离环境、多 profile、多实例的场景下全都指错地方（还会互相写同一个日志）。
- 现在按 `DSH_HOME`（纯空白视为未设）→ `~/.dsh` 解析，与宿主 `dsh-home-paths` 的 `resolveDshHome` 同一个优先级。

### 模型扫描的两个边界

- **时间预算**（默认 4 秒，`maxScanMs` 可调）：条目数封顶挡不住网络盘。README 明确支持 `DSH_LOCAL_MODELS_DIR=\\NAS\share\models`，NAS 上两万次同步 `readdir` / `stat` 足以把宿主主线程钉住十几秒，面板看起来是「点了没反应」，而且没法取消。超时就停并标 `truncated`，不假装扫全了。
- **目录身份去重**（`dev:ino`）：符号链接循环（`~/models/loop -> ~/models`）靠路径字符串拦不住 —— 每深一层名字都不同，只能一路撞到条目上限。

### 面板窄宽度布局

- 设置页在窄窗口下把 `S.row` 挤成单行：按钮字被拆成竖排（「一 / 键 / 配 / 置」），「保留思考模式」一个字一行，模型列表的名字列只剩一条缝。
- `S.row` 与 provider 行改为可折行（`flexWrap: 'wrap'` + `rowGap`）；按钮、下拉、复选框说明 `flexShrink: 0` 且 `nowrap`；模型列表列与结果说明给最小基准宽 `flex: 1 1 220px / 200px`，挤不下时折到下一行而不是压扁。

### 面板去掉常驻说明，改用结构 + info 图标

- 常驻的说明段与帮助文字不再占版面：本机模型 / 导入本地模型 / 一键拉起命令 / 五个列表 / 轻量注入正文 / 一步到位等处的补充说明收进 `Info` 图标（内联 SVG 圆 i，`title` 与 `aria-label` 同句、`role="img"`、可聚焦），悬停和读屏都拿得到。
- provider 行里重复的 `row.state.label` 纯文本去掉（行首 badge 已带同一句，作为 title）；空态压成一句「还没有 provider」。合并风险提示与按钮文案更短（「正在配置…」「装不下，先勾选确认」）。
- 首次使用仍看得懂点哪里：标题 + 控件自解释；端口 / 上下文 / provider id 这些视觉上只靠标签的输入补了 `aria-label` 与 `placeholder`；危险操作（删除、对账、归并两段式确认）的 title 与按钮文案原样保留。
- `test/client.mjs`：递归保护改为按调用栈去重，新增采集 `tips`（Info 图标的 aria-label / title），Ollama 别名与普通 gguf 别名的断言改为检查图标说明而不是常驻文本。

### 发布

- 加 `prepublishOnly: npm run verify`：之前「发之前先跑测试」全靠人工记得。
- README 补 `detectPrivateNetworks`、对账新语义、数据目录跟随 `DSH_HOME`，以及 `engines.dsh` 不满足时宿主是**直接拒绝加载**（`dsh-app-boot` 的 `evaluatePluginCompatibility` 抛错，需要 `dsh plugin allow-version` 显式豁免）而不是警告。

### 测试

- `test/provision.mjs` 新增两组：`enabled: false` 时一次探测请求都不发、配置一次都不写、自检文案说清「不探测也不写」；启动对账默认 `updates === 0` 且日志是「只报告，没写」，`provision.reconcileApply: true` 时才写一次。回退旧代码跑这两组有 6 项失败。
- `test/config.mjs` 重写：`DSH_HOME` 跟随、`launchTimeout` / `smokeTimeout` / `detectPrivateNetworks` 三个默认值、注入正文与可见工具集对齐。
- `test/panel.mjs` / `test/autodetect.mjs` 按新默认语义改断言（私网 / CGNAT / ULA / `.local` / 单标签默认不算本地）。
- `test/launcher.mjs` 新增「时间预算用尽就停」「符号链接循环不往下钻」两条，回退旧代码第一条即失败（收到 3 个而不是 0 个）。
- `npm run verify` 全量通过。

## [0.6.10] - 2026-12-24

一句话：**dsh-purge-safe 的原始提示词整段删掉，不再压缩成自己的形状；轻量提示词只由 dsh-local-trim 自己注入。**

- 0.6.9 仍把 `dsh-purge-safe:system-head` 当成可以 `spliceInject` 的注入段，相当于把别人 32K 的段壳保留、换成我们的正文。这个插件只在本机存在，其他机器不装，没必要为它保留一套“压缩 dsh-purge-safe 注入”的兼容逻辑。
- 注入识别收紧为只认本插件自己的段与旧 `dsh-purge` / `dsh-purge:*`。`dsh-purge-safe`、`:system-head`、`:anchor` 整段删除，不换正文、不留空壳。
- 删除后由本插件照常注入一页纸：有 purge 环境时补 `dsh-purge` 段，没有时用自己的 `local-trim:inject`。`dsh-purge-safe:runtime-facts` 是运行事实，不属于提示词注入，保留原文。
- `test/hostnames.mjs` 回归改为断言：原始 `HEAD-ONLY` 正文一个字都不剩、没有 `dsh-purge-safe:system-head` 壳、恰好只有一个本插件注入段；实机 21 段 + anchor 的合成输出正文仍为 4,230 字符（测试正文 5 字符）。`npm run verify` 全量通过。

## [0.6.9] - 2026-12-23

一句话：**修复 DSH 0.3.0 / dsh-purge-safe 2.0.5 下的“只省 40%”：新段名不再逃过裁剪，也不再拿轻量提示词覆盖无关的 runtime-facts / anchor。**

### 根因

- 实机 58,189 字符共有 21 个真实段，旧 13 条有效 dropSections 只命中 `dshpg-capabilities`（1,624 字符）。看起来像“提示词本来就没多少可裁”，实际是段名漂移让大部分规则打空了。
- `dsh-purge-safe:runtime-facts`（836）与 `:anchor`（18,039）只是沿用旧前缀。原判据 `startsWith('dsh-purge')` 把 runtime-facts / anchor 全当成同一份待替换注入；结果不是删掉，而是又写一份轻量提示词。实测 raw 21 段 → 25,065 字符，其中 `system-head` 32,364 与 `runtime-facts` 836 都被换成了 983 字符注入，精确解释日志里的“丢 1624 / 输出 25065”。
- 新版本把搜索引擎提示改名为 `union-search:engines`（1,700），旧配置里的 `free-search:engines` 不命中。新锚点叫 `dsh-purge-safe:anchor`，旧配置里的 `dsh-purge:anchor` 从来不是新名字。
- 最大单段 `computer-use:dsh-cua` 有 17,701 字符，而本地白名单没有 `cua_run_code`。`tools.restrict` 对 scoped 注册的 CUA 不生效，schema 里仍看得到它，但没必要保留整篇使用说明。

### 修复

- 注入段只认自己的名字、旧 `dsh-purge` / `dsh-purge:*` 注入，以及 `dsh-purge-safe` / `dsh-purge-safe:system-head`。不再吞 `runtime-facts` 或 `anchor`。
- 旧的 drop 名字继续生效：`free-search:engines` → `union-search:engines`，`dsh-purge:anchor` → `dsh-purge-safe:anchor`。不改写已保存的自定义 profile。
- 白名单外的工具说明裁剪：`computer-use:dsh-cua` 只在 keep 不含 `cua_run_code` / `cua_*` 时丢；`bcdp-browser` 同理按 `bcdp_*` 判定。用户把 CUA 加回 keep，说明也回来。
- 新增 `test/hostnames.mjs`，用实机 21 段名字与长度回归：同输入 + anchor 的正文从旧算法约 41K 降到 4,230（测试注入 5 字符；真实 983 字符正文则约 5.2K）。核对 runtime-facts 原文保留且只有一份替代注入、pty 工具段不误删、keep 含 CUA 时说明保留。
- `npm run verify` 全量通过。

## [0.6.8] - 2026-12-23

一句话：**启动等待默认从 20 秒提高到 180 秒，35B 级模型冷加载不再在监听前被当成失败回收。**

- 现场：launch 正常找到 llama-server 并拉起进程，但等待 20 秒连接不上就返回失败；这 20 秒正是 `launchTimeout` 的旧默认值。35B 权重映射、分配 KV cache 与初始化可能超过 20 秒，超时后插件还会回收自己刚起的进程，下一次仍要从头加载。
- `lib/config.js` 的 `launchTimeout` schema 默认改为 **180 秒**；`lib/index.js` 运行期无有效值兜底同步为 180；`client.js` 设置页缺省提示同步为 180。
- 可配置范围保持 **3–600 秒**，用户在面板或配置中显式填写的值仍生效；已有的 `smokeTimeout`（试跑首字等待，默认 60 秒）不变。
- 新增 `test/config.mjs`：钉住 schema 默认 180、显式配置（420）不被覆盖、面板默认提示与 schema 一致，并纳入 `npm run check` / `npm run test:unit`。
- `npm run verify` 全量通过（含新增配置套件）。

## [0.6.7] - 2026-12-23

一句话：**修 Windows 上 `~/AI/llamacpp/bin` 便携安装的 llama-server 找不到，导致「一键配置并试跑」卡在 launch。**

### 根因与修复

- 实际二进制在 `C:\Users\Lyonl\AI\llamacpp\bin\llama-server.exe`，候选表只有 `%LOCALAPPDATA%\llama.cpp\llama-server.exe`、`~/AI/llama.cpp/llama-server.exe` 和 PATH —— 三个都不命中，于是 `planLaunch` 返回「本机没找到 llama.cpp 的可执行文件」。
- 候选表补上 Windows 常见安装布局：`~/AI/llamacpp/bin/llama-server.exe`、`~/AI/llamacpp/llama-server.exe`，以及自行编译常见的 `~/llama.cpp/build/bin/llama-server.exe`、`~/llama.cpp/build/bin/Release/llama-server.exe`、`~/AI/llama.cpp/build/bin/llama-server.exe`、`~/AI/llama.cpp/build/bin/Release/llama-server.exe`。
- 查找顺序仍是显式 `LLAMA_SERVER_BIN` → 标准位置 → 常见目录 → WorkBuddy → PATH；显式环境变量优先级不变。`llama-server --help` 的能力探测与自动参数拼装沿用原路径。

### 验证

- 新增 Windows 回归：便携包 `bin` 与 `build/bin[/Release]` 都在候选里；只让便携包路径「存在」时，`planLaunch` 认出它并进入「需要模型文件」，不再报没找到。
- 实机用 Qwen4-35B-A3B Heretic 第一分片调用 `planLaunch({ port: 8090, modelPath })`：返回 `ok:true`，命令为实际存在的 `AI/llamacpp/bin/llama-server.exe`，参数含 `-m`、`--port 8090`、`--alias`、q8_0 KV、`-c 65536 --n-predict 8192`。
- 只验证了可执行文件解析与参数生成，没有额外拉起第二份 35B 进程；原 8080 上手动启动的进程不碰。
- `npm run verify` 全量通过。

## [0.6.6] - 2026-12-23

一句话：**修掉 0.6.5 没修到的地方：面板入口自己传了 `depth: 2`；同时把普通模型库从固定层数改成按预算递归，不再对目录布局打补丁。**

### 为什么 0.6.5 还不够

- 0.6.5 只改了 `scanLocalModels()` 的默认参数；但面板的 `modelsPanel()` 调用处写死了 `scanLocalModels({ depth: 2, dirs })`，显式参数覆盖默认值，所以点「重新扫描」走到的仍是两层。
- 只把默认 `2` 改成 `3` 也只是把墙挪了一格：`gguf/<家族>/<变体>/<微调或修复批次>/<权重>` 再深一层又会漏。
- 0.6.6：`modelsPanel()` 不再传布局相关的深度；`scanLocalModels()` 未指定 `depth` 时持续按目录递归，由已有的 `maxEntries` / `maxModels` / `maxMagic` 预算封顶。`Downloads` 仍只扫一层，显式传 `depth` 的调用保持原语义。

### 验证

- 新增宿主侧集成回归：真的 `apply(ctx)` 并调用 `models` bridge 路由，扫描临时模型库下 `gguf/family/variant/<权重>`。修复前面板确实漏掉该文件（红），修复后命中（绿）。
- launcher 的默认扫描回归再加一层子目录，覆盖到固定 `depth = 3` 也看不见的路径；验证分片求和、后续分片不重复列、投影标记和显式深度限制。
- 实机原目录：默认扫描 164 个条目、约 64–101 ms，命中 Heretic 与 UD 两份 Qwen4-35B-A3B 主权重及投影，无截断无目录错误。
- `npm run verify` 全量通过。

## [0.6.5] - 2026-12-23

一句话：**本机模型扫描的默认深度从两层提到三层，`AI/models/gguf/家族/变体/权重.gguf` 这种四层布局不再漏扫。**

### 为什么

- 「本机模型 · 一键配置」默认只向下走 `depth = 2`。LM Studio 的 `models/<发布者>/<仓库>/<权重>` 刚好够用，但本机 gguf 实际按 `~/AI/models/gguf/qwen4-35b-a3b/<量化或微调目录>/<权重>` 存放，文件在根目录下第三层子目录里；扫描器走到第二层就返回，磁盘上两个 29.84 GiB 的 Qwen4-35B-A3B 主权重完全不可见。
- 实机扫描：修复前 `scanLocalModels()` 命中 0 个本地 gguf；修复后 124 个目录项、约 110 ms 内命中两份主权重（分片合计 32,036,540,704 B），并读出 `Qwen4-35B-A3B`、上下文 1,048,576。视觉投影 `mmproj-BF16.gguf` 仍经 `general.type` 标为 `mmproj`，不会冒充主模型。
- 只调整默认值；显式传 `depth` 的调用方不受影响，Downloads 仍固定只扫一层，条目、模型数、魔数读取次数上限不变。

### 验证

- 新增回归：`test/launcher.mjs` 的「默认深度覆盖 AI/models/gguf/家族/变体/权重」。修复前断言失败，修复后通过；同时覆盖分片体积求和、后续分片不重复列、投影标记。
- `npm run verify` 全量通过（语法 / 单元 / 宿主集成 / 平台模拟）；`test/launcher.mjs` 85 项通过。

## [0.6.4] - 2026-12-23

一句话：**控制面板新增「设置 → 本地模型裁剪」入口；插件详情页照旧可达。**

### 改了什么

- 控制面板改挂 DSH 官方的 `settings.section`（`id: dsh-local-trim`，`order: 100`，标签「本地模型裁剪」）。不再注册旧的 `plugins.detail.section`：最新版 DSH 会把注册包自己的 `settings.section` 自动认领到 `dsh-local-trim` 的插件详情/行页面，两处都渲染同一块设置页组件，只注册一次就不会在详情页里重复出现两份面板。
- `dsh.client.inject` 增加 `@deepseek-ai/dsh-client-ui-settings`，确保设置槽位先于本插件加载。组件本身仍只依赖 `react` 与原有 HTTP bridge，不引入新的运行时依赖。
- 测试：渲染自检补齐官方 owner props `{ id, close }` 下的加载与状态显示，并断言只注册 `settings.section` 一条；发布自检增加 settings 模块声明检查。

### 验证

- `npm run verify` 全量通过（语法 / 单元 / 宿主集成 / 平台模拟）。
- 复现命令：`node test/client.mjs`、`node test/publish.mjs`。

## [0.6.3] - 2026-12-23

一句话：**provider 的自动 id 从第一次导入起只标识后端，不再把首次导入的模型名写进身份。**

### 为什么

- 旧规则 `local-ollama-<模型 slug>` 只是在描述导入当时挂的那个模型。同一个 provider 之后对齐、追加、删除模型，`models:` 变了，id 和据此生成的 `Ollama · local-ollama-qwen3-...` 不会变。模型权重早已不在，面板却还像在展示 Qwen3 —— provider 应是后端实体，模型列表才是可变的成员。
- `defaultProviderId()` 现在返回稳定后端 id（`local-ollama` / `local-llamacpp` / `local-vllm` / `local-lmstudio` / `local`），与模型名无关。新导入从第一条起就不会产生模型名 id 和过期显示名。
- 新增 `allocateProviderId()`：同端点沿用稳定 id；只有通用名已被**另一个端点**占用时才追加端口（同端口再冲突才追加序号），后缀同样不依赖模型。显式填写的 provider id 仍原样保留。

### 归并

- `planConsolidate()` 的输出身份固定为通用后端 id。旧 slug 条目即使存活模型更多、成为 profile winner，也会把调参写入通用键、自动显示名改成稳定名，并把旧键列入删除；用户自定义的显示名保留。
- 宿主侧归并写入后会登记通用键的路由，已有通用键被覆盖时不会又被当成 loser 删除。
- 留存的旧单条 slug provider 仍可能需要面板的归并/删除清理；本版自动修复的是新建身份与用户确认的归并目标。实际本机配置在 0.6.2 已收敛为 `local-ollama`。

### 验证

- 纯测试：provider id 对同一后端不同模型保持相同；跨端点撞名分配稳定后缀；归并中旧 slug winner、自定义显示名、单条旧 slug 迁移。
- `npm run verify` 全量通过。

## [0.6.2] - 2026-12-22

一句话：**对齐不再把 embedding 模型当成聊天模型写回配置；同一后端注册出好几条重复 provider 时，面板上一键预览、归并成一条。**

### 为什么

- 点「对齐」后 `nomic-embed-text:latest` 被写回 `models:`，状态又把「不在后端」算错。根因是之前只比较模型 id：Ollama 的 `/api/tags` 会列出向量模型，能列出 ≠ 能对话。现在对齐/对账前先并行 POST 各模型的 `/api/show`，读 `capabilities`；没有 `completion` 的列为 ignored，不再写回；探测失败或没有能力字段时保守当可用，不按名字猜。
- 同一台 Ollama 被多次按模型注册，导致面板里三条 `local-ollama*` 重复项、每条各有一半模型。新增 **归并重复项**：按规范化端点分组，状态带出 `duplicates` 计数；操作两段式（`apply:false` 只预览，`apply:true` 才写）。每条先过滤非对话模型，再取各自声明且存活模型的并集，winner 优先保留自己的调参，其余重复项通过 `mutate unset` 删除；只并本机/局域网本地 provider。
- 顺手堵住两个会在归并时暴露的坑：`/api/tags` 给未知上下文的兜底值带 `guessedContext:true`，之前 `planAlign` 会把猜测值写进新增模型，现在只写真值；归并排序改为按「自己声明且存活」的模型数而不是补齐后的总数，避免自动补出来的模型左右 winner。

### 新增

- 面板：重复 provider 黄色提示 +「归并重复项 / 确认归并」按钮；预览展示保留哪条、保留哪些模型、忽略哪些非对话模型、删除哪些重复项。
- 配置项说明补充：`/api/show` 能力探测、重复项归并；状态里的非对话声明与普通「已不在后端」分开计数。
- 测试：能力探测单元、对齐/对账过滤 embedding、归并纯函数、宿主侧 16 路由集成（三条重复 provider → 一条，embedding 清除，调参保留，preview 不写盘）。`npm run verify` 全量通过。

## [0.6.1] - 2026-12-16

一句话：**这个插件原来只有在装了 dsh-purge 的机器上才真的裁得动 —— 碰上「完整段」(`complete: true`) 时它一直在静默空转，而完整段不是 dsh-purge 的专利。这一版把它做成与 purge 无关，同时补上第二道关：真正写进会话的系统消息。**

### 根因：完整段不是 purge 的私事

宿主遇到带 `complete: true` 的段时，把它当成**唯一**的系统提示词：瀑布跑完之后
`presentation.sections = [completeSection]`（0.3.0 `dsh-system-prompt/src/index.ts:806`，
0.2.2 `lib/index.js:390` 同义），而且那份正文取的是**注册时**的定义，不是瀑布返回值。
后果是双重的 —— 在瀑布里删掉它、或者另加一段注入，都会被宿主整块丢掉，日志里毫无痕迹。

0.6.0 及之前，代码里对这件事的处置是「补一段名叫 `dsh-purge` 的段」，
依据是「宿主在 complete 路径上只保留 `startsWith('dsh-purge')` 的段」。
**那条只在被 dsh-purge-safe 打过补丁的宿主上成立**。原版宿主只留 complete 那一段，
于是补出来的段被静默丢弃：探针实测 27K 正文进、27K 正文出，一个字没裁，
而面板与自检全绿。这就是「这个项目本来就不该依赖 dsh-purge」的具体落点。

触发完整段的也不止 purge：`dsh-persona` 的 `complete` 配置项（安装根
`dsh-persona/lib/index.js:41`）、dsh-purge-safe 的 minimal 预设、以及任何第三方插件
自己注册的 `complete: true` 段。所以判据按 `complete === true` 认，**不按段名认** ——
段名是别家的私事。

**① 完整段改「原地换正文」（P0）。** 唯一可行的位置是原地改它：名字、order、complete
标志全部保留，宿主照旧只留它一段，但正文已经是一页纸。丢它无效（宿主重建），补段也无效
（宿主丢弃），只剩这一条路。

**② `systemUpdates` 是第二道关（P0，与 ① 同源）。** 只改 `sections` 不够。宿主写进会话的
系统消息来自**瀑布之前**的快照（0.3.0 `dsh-system-prompt/src/index.ts:839-843`），
所以 `out.systemUpdates(false)` 拿到的仍是 27K 原文 —— 装配返回值看着裁了，
模型实际收到的还是原文。现在包一层 `systemUpdates`，按
`update.message.source.sections[].contentIndex` 把那一块正文换掉（只动
`source.kind === 'system-prompt'` 的块）。探针实测：修前 update 块 26599 字符，
修后 15 字符且首块就是轻量正文。

**③ 0.2.2 上连 `complete` 标志都拿不到（P1）。** 0.2.2 的宿主在
`lib/index.js:392` 写的是 `completeSection = { ...assembled }` —— 只 spread 了
name / text / interpolate，**标志丢了，对象也不是输入里那一个**。所以 0.2.2 上
① 的判据（`section.complete === true`）永远不成立。补一条形状判据：
这一层交出去 N 段、回来的只有 1 段，且那段的名字我们交过 ⇒ 只可能是完整段覆盖。
两张表（`completeNames` / `sectionNames`）都按 **agent** 键 —— 装配可以并发，
用全局变量会把 A 的完整段名喂给 B。名字过期（用户关掉 persona.complete）就删掉，
免得下一轮拿着不存在的名字空转。

**④ 同一装配里 purge 的 `:system-head` 也带同一份原文（P1）。** 完整段已经把注入换成
轻量版了，再给 `:system-head` 写一遍等于给模型发两遍。改成**保留段壳、清空正文**
（空正文在宿主里就是「撤回这段指令」），不重复。

**⑤ schema 瘦身那句告警是假警报（P2）。** 判据原来是「开了 schemaTrim 但装配里没有
tools」。而瀑布层的输入**永远**没有 tools（`assemble()` 最后才 `{...presentation, tools}`，
0.3.0 `probe` 实测输入只有 sections / contexts / variables），所以这句在现役机器上
每次启动都误报 —— `C:/Users/Lyonl/.dsh/local-llm/local-trim.log` 里
2026-12-15T18:59 / 19:07 / 19:17 三处都是它。真正的瘦身在接管层做（那里拿得到 tools），
所以只有**接管层没装上**时瘦身才真的失效。新判据：`!takeoverState.ok` 才说，且只说一次。

**⑥ 补段不再冒用别人的段名。** `injectSectionName()` 现在恒用本插件自己的名字 ——
装了 purge 时仍然沿用 `dsh-purge`（它按精确名工作、宿主补丁也只认这个前缀），
没装时用自己的。原来那段「有 complete 段就必须用 PURGE_SECTION」的推理跟着 ① 一起作废。

### 兼容性结论

`engines.dsh` 仍是 `>=0.1.7-rc.1`。**没有新增任何 API 依赖** —— 这一版去掉的依赖比加的多
（不再依赖 purge 的段名约定、不再依赖 `complete` 标志的存在）。

真栈验证（`Context` + 真 `SystemPrompt`，两条线各跑一遍）：

| 宿主 | 情形 | 修前 | 修后 |
|---|---|---|---|
| 0.3.0-rc.2 | 完整段 + 无 purge + 本地 | 27015 字符，`dsh-purge` 段凭空多出 | **15** 字符，只剩 `persona:complete` |
| 0.3.0-rc.2 | 同上，看 `systemUpdates` | update 块 26599 字符 | update 块 **15** 字符 |
| 0.3.0-rc.2 | 无完整段（普通路径） | 1843 字符 | 1843 字符（不变） |
| 0.3.0-rc.2 | 完整段 + 云端 provider | 原样 | 原样 26599 字符，一字不动 |
| 0.2.2-rc.5 | 完整段 + 无 purge + 本地 | 26614 字符（标志丢失，认不出来） | **15** 字符 |
| 0.2.2-rc.5 | 完整段 + 云端 | 原样 | 原样 26599 字符 |

### 测试

新增 `test/complete.mjs`（4 个场景 / 17 条断言，已进 `test:unit` 与 `check`）：
① 完整段无 purge（含 `systemUpdates` 断言）② 完整段 + purge `:system-head` 同时在场
（轻量正文只出现一次、头 80 / 尾 96 保留）③ 云端一字不动 ④ **0.2.2 语义**（宿主丢标志
仍能裁）+ 同机切云端不受影响。

宿主替身 `makeHost(sectionList, toolList, flavour)` 的 `'v022'` 分支故意丢 `complete`
标志 —— 这是唯一能测到 ③ 的形状。`systemUpdates` 替身必须用**瀑布之前**的快照算，
用 transformed 算等于把第二道关偷偷放宽。

## [0.6.0] - 2026-12-16

一句话：**适配 DSH 0.3.0（现为 `latest`），同时不丢 0.2.2 —— 0.3.0 改了三处 API 形状、一处错误文案、一处路由默认值，其中两处会让裁剪「整块静默失效」而不是报错。**

0.3.0 的改动有个共同形状：**没有一处抛在显眼的地方**。`tools.schemas()` 没了、`restrict` 的拒绝文案换了词、`WebRoute.auth` 默认值从「无」变成 `'required'` —— 三样单独看都是小改，合起来的效果是面板显示「工具白名单 15 项 / 已裁剪 2213 字符」，实际一个 `restrict` 都没装上、桥接口整片 503。所以这一版的重点不是「加功能」，是**把判据从「没抛错」换成「真的调到了」**。

同时顺手挖出两处与 0.3.0 无关、但在现役 0.2.2 上就已经在悄悄做错事的接缝（第一条和第六条），一并修掉。

### 0.3.0 适配（五处）

**① `tools.schemas()` 被删（P0）。** 0.3.0 把 `schemas()` 和 `definitions()` 从 ToolRegistry 上整个移除，只剩 `get` / `getAll` / `restrict` / `register` / `include`（0.2.2 `lib/index.js:589`/`:579` → 0.3.0 `src/index.ts` 只剩 `:373`/`:387`）。而 `visibleNames()` 只调 `schemas()` ⇒ 0.3.0 上抛 `TypeError` ⇒ catch 返回 `undefined` ⇒ `plan()` 在 `names === undefined` 处早退 ⇒ **工具面裁剪整块失效，日志里一行痕迹都没有**。改成先 `getAll(agent)`、失败再退回 `schemas(agent)`，谁先成功用谁；两个都抛才算拿不到（拿不到就不裁，不瞎裁）。

**② `restrict` 的拒绝文案 global → inherited（P0）。** 被拒的 scoped 工具名要从错误消息里抠出来，下一轮跳过 —— 原来正则只认 `unknown global tool(s)`，0.3.0 改成 `unknown inherited tool(s)`（`0.2.2 lib/index.js:466` → `0.3.0 src/index.ts:293`）。正则不命中 ⇒ 走 `listed === null` 分支 ⇒ 每轮整批不裁剪。现在两侧措辞都认，且允许混搭（`unknown inherited tools ... known global tools`）。

**③ `WebRoute.auth` 默认 `'required'`（P1）。** 0.3.0 的 `WebRoute` 多了 `auth?: WebAuthenticationRule`，缺省解析成 `'required'`（`dsh-host-webserver/src/index.ts:781`）；`'required'` 且没有 Peer 时直接 503 `authentication unavailable`。本面板是回环控制口，本来就自己用 `guard()` 校验 loopback + Host + Origin，不依赖宿主的 Peer 体系 —— 不显式声明就整片 503。15 条路由统一加 `auth: 'anonymous'`。0.2.2 的 `WebRoute` 没有这个字段，`register` 只读 `kind`/`path`/`handler`，多一个键是纯冗余。

**④ `sessionProjections.stateOf()` 被标 deprecated（P1）。** 0.3.0 上首次读每个 key 都会 `logger.warn` 一句；而 `providerOf()` 每轮装配都调一次 ⇒ 日志被这句刷满。正规读法是 `agent.model.current()`（`dsh-agent/lib/types/model-selection.js:81`，两版同形，内部就是 `pending ?? lastUsed`，没记录则退回 `options.provider/model` —— 和原来手算的完全是同一件事）。改成先走 `agent.model.current()`，投影那条留着兜底更老/更简的 agent 实现。

**⑤ client 条目表：判据写的属性在两版里都不存在（P2）。** `reviveClientHalf()` 原来判 `pkgMeta instanceof Map` —— 0.2.2 与 0.3.0 的 `grep -c pkgMeta` 都是 **0**，这条分支从没进过，等于「面板没编进条目表时自动补一次」这个能力一直是死的。改用公开的 `graph()`（0.2.2 `lib/index.js:636` / 0.3.0 `src/index.ts:745`，两版同形）+ `dirty`(Set)/`flush`：先查条目表，不在表里且能触发重扫才触发，不能就只报状态。`composed` 作为更早构建的兜底。

### 与 0.3.0 无关，但同样是「静默做错」（两处）

**⑥ dsh-purge 的 guard symbol 认错了（P0，现役 0.2.2 上就在错）。** 接管 `prompt.assemble` 时要转发 dsh-purge 的 guard slot，它 400 ms 心跳读到 slot 还在就只刷新自己的 `slot.rewrite`，不会重装访问器覆盖我们。原来只转发 `Symbol.for('dsh-purge.assembleGuard')`，而本机 `dsh-purge-safe` 2.0.5 认的是 `dsh-purge-safe.assembleGuard` ⇒ 它找不到 slot、判定「还没装」、重新 `defineProperty`，把本插件压到内层，于是 25K 原文又被它自己那层前置回来 —— **注入一个字都没裁（探针实测 15000/15000）**，而自检里「assemble 接管 ✓」照样绿。改成转发**一组** symbol（`ASSEMBLE_GUARDS`），两个都转。

**⑦ `credentials.describe()` 在 0.2.2 上不存在（P2）。** 0.3.0 有 `resolve` + `describe` + `describeRecord` + `listRecords`（`src/index.ts:218`/`:226`/`:258`/`:268`），0.2.2 只有 `resolve`。`credentialStates()` 调 `describe()` 会拿到 `undefined` ⇒ 一律判「未配置」。已用 `?.` + 环境变量兜底，两版都不会崩，也不会误报「没配 key」。

### 兼容性结论

`engines.dsh` **不用改**，仍是 `>=0.1.7-rc.1`。宿主的兼容检查是 `semver.satisfies(v, range, { includePrerelease: true })`（0.3.0 `dsh-app-boot/src/plugin-compatibility.ts:51-52`，0.2.2 `lib/index.js:1100` 同一行逻辑），所以 `0.2.2-rc.5` / `0.3.0-rc.2` / `0.3.0-alpha.1` 全部落在范围内 —— 不用为了 prerelease 放宽区间。

真栈验证（不是推演）：

- **0.3.0-rc.2 全栈探针**（`Context` + `SessionDataService` + `SystemPrompt` + `ToolsService` + `NativeToolRegistry` + 真 agent scope）：装配 4589 → 2213 字符，`web-surface` 被丢、注入段就位、scoped 工具被剔出 allow 后 restrict 正常装上。
- **0.3.0 真 webServer**：15/15 路由 `register` 成功，真发 `POST /api/dsh-local-trim/status` 回 **200**（未加 `auth: 'anonymous'` 时是 503）。
- **0.2.2 现役宿主**：`npm run verify` 全绿，面板与桥接照常，日志里「控制面板 UI 已进入 client 条目表」正常打印。

### 测试

新增 `test/compat.mjs`（6 组，已进 `test:unit` 与 `check`）：0.3.0 形状（只有 `getAll`）、0.2.2 形状（只有 `schemas`）、两种措辞各自独立成立、`agent.model.current()` 路径不读投影、缺 `model` 时退回投影、两个读法都没有时不瞎裁。判据一律是**「restrict 真的被调到了」**而不是「没抛错」—— 这条差别正是 ① ② 能活到线上的原因。

另外三套加了断言：`selfcheck.mjs` 钉 purge 双 symbol 转发（只转一个时该用例红）、`client-host.mjs` 桩改成 `graph()`+`dirty`+`flush` 并补「只有私有 `composed`、没有 `graph()`」场景、`bridge.mjs` 钉每条路由都声明 `auth: 'anonymous'`。

## [0.5.8] - 2026-11-26

一句话：**0.5.7 发布之后又做了两轮独立审查，补掉 18 处接缝（其中 1 处 P0 换了个壳复活、1 处只在别人的机器上才踩到），README 与 package.json 重写成「能一眼看懂这是干什么的」。**

0.5.7 已经发到 npm（2026-11-25T17:25Z，与 tag `v0.5.7` 同一个 commit），所以下面这三段不能像原计划那样补进 0.5.7 的段落里 —— 它们落在发布之后，单独成一版。

三段按顺序是：**第一轮审查**（把 42 条旧结论逐条回现码复核，再按「规则写在 A 处、B 处没跟上」重扫）、**第二轮审查**（把第一轮修完的代码本身当审查对象，找出「修复引入的新接缝」）、**跨设备核验**（换一台机器还成不成立）。每一条都配了回归，能反向验证的都在 CHANGELOG 里写了「改回旧写法哪条用例会红」。

后面还有一段「文档重写」：README 从 1336 行压到 368 行，把「痛点 → 做了什么 → 怎么装 → 怎么配」的顺序摆正；`package.json` 的 `description` 改成中文，`keywords` 补齐到 10 个便于 npm 检索。

### 第一轮审查之后的 8 处接缝

审查报告见仓库根的 `代码审查报告-v0.5.7.md`。它做的是另一件事：把 42 条旧结论逐条回到现码复核
（确认哪些真修了、哪些是误报），再按「规则写在 A 处、B 处没跟上」这个共同形状重新扫一遍。
扫出来的 8 条里 1 条是 P0，其余 7 条都会在特定条件下悄悄做错事。**这些都是在 0.5.7 发布之后才发现的，所以落在这一版。**

**① 停不掉后端（P0）。** Windows 上 `stopProcess` 的 SIGTERM 轮发的是 `taskkill /PID n /T` —— 没有 `/F`。
实测对自成进程组的 console 子进程直接 exit 255、stderr 回「只能强制终止此进程(带 /F 选项)」，
而代码把「stderr 非空」当成失败 `return`，**后面那轮带 `/F` 的 SIGKILL 永远跑不到**，pid 仍然活着。
用户看到的是「停止」点完什么都没发生，只能手动 `taskkill /F`。改三处：SIGTERM 轮就带 `/F`、
第一轮失败不再提前 return 而是记进 `firstNote` 继续走第二轮、退出码 `128`（本机实测 = 进程已不存在）也算成功。
**为什么活到发版**：这条分支在 CI 的 Linux runner 上根本走不到，而 `stopProcess` 原来没有注入点
⇒ 测不了 ⇒ 没人测。顺手加了 `[test-seam] input.platform` 与 `fakeTaskkill` 桩，补了 4 条用例。

**② `taskkill` 的中文报错识别不了。** 中文 Windows 的 stderr 是 GBK，Node 按 UTF-8 解出来全是 U+FFFD，
于是 `/not found|没有找到|找不到/i` 永不命中，「进程早就没了」被当成失败报给面板。改成先看退出码，
再看解码结果里有没有替换字符，有就提示「系统输出不是 UTF-8，无法显示原文」而不是瞎猜。

**③ `.cmd` 包装不存在也报「已启动」。** `needsShell` 走 `cmd.exe` 时 `child.pid` 是 cmd 的 pid，
脚本根本没被调用也照样 `spawn` 成功。补一条存在性校验（`safeExists`），并让 `setImmediate` 的
`spawn` 兜底在 shell 模式下不再算成功 —— 那个信号只证明 cmd 起来了。

**④ 半开连接能把整条 bridge 锁死（P1）。** 路由原来先 `enter(name)` 拿锁、再 `await readJsonBody`。
如果客户端发完 header 就不发 body（也不关连接），`readJsonBody` 永不 settle，锁永久 inflight，
**之后所有同路由请求排到死，不重启 DSH 不恢复**。改成先读 body 再拿锁，并给 body 读取加 15 秒超时
（`BODY_READ_TIMEOUT_MS`）、补齐 `aborted` / `close` 两条路径。失败回 413 / 400 / 408，各带稳定 code。

**⑤ 排队等太久只说「在跑」。** 锁被占住时后来的请求无限等，面板一直显示「在跑」。加 10 分钟上限
（`GATE_WAIT_TIMEOUT_MS`），超时回 503 `gate-timeout`。**这里有个坑**：`releaseLock` 是「原地交接」
语义 —— 队列里第一个等待者拿到锁的所有权，**不等了却没人接，锁就永久泄露**。所以超时必须把后账做完：
`abandoned` 标记 + 派生的 promise 在值到达时自己 `release()`。

**⑥ KV 预检口径没闭环（P1）。** `planLaunch` 定下「现代引擎用 `q8_0` KV 缓存」（`lib/launcher.js:757`），
但两处 `estimateKvBytes` 调用都没把 `cacheType` 传进去 ⇒ 按 f16 估。实测同一个模型：f16 = 16384.0 MiB、
q8_0 = 8704.0 MiB，**高估 1.882 倍**，后果是「一键配置」把一个装得下的模型判成 `risky` 拦在预检。
面板不能跑 `--help` 去现探（那是同步 8 秒子进程 × 每行模型），所以记「上次真起进程用的类型」
（`kvCacheTypeHint`），实测起过一次之后预检就是对的。顺手把「只探到 K 侧」的式子也修了：
缺一侧时原来拿已知侧乘 2（低估），现在补 f16 再取平均。

**⑦ 一处忙、全盘灰（P1）。** `client.js` 里 15 个按钮的 `disabled` 全是 `busy !== ''` ——
「扫描本机模型」要跑十几秒，期间连「看日志」「刷新」都点不动，用户唯一能做的就是等。按域建模：
`lockKeysOf(label)` 把动作分到 `endpoint` / `disk` / `status` / `config` / `process` / `provider:<id>`
六个域，`busyBlocks` 只在域相交时才灰。纯读的「看日志」永远不挡。

**⑧ 一键配置成功会冲掉草稿（P1）。** `runAdopt` / `runImport` 成功后无条件 `await load()` 重载表单 ——
用户在表单里改了一半（比如刚加了 `--numa`）再点「一键配置」，改动被悄悄覆盖，没有任何提示。
改为 `reloadIfClean()`：草稿没动就照常重载，动过就只刷新状态并明说「没敢覆盖你的草稿」。

**另外两处「测试本身不可信」：**

- **CI 少了三套件（P1）。** `.github/workflows/test.yml` 手写 `node test/xxx.mjs` 清单，漏了
  `bridge.mjs` / `client.mjs` / `legacy.mjs` —— 也就是上一段刚加的那三套。等于回归网有三个洞。
  补进 unit job；`bridge` / `client` 另补进 windows / macos job（它们只有真机跑才有意义）。
- **`platform-sim.mjs` 可能什么都没验（P1）。** 它的全部结论建立在「`Object.defineProperty` 改
  `process.platform` 之后 `launcher.js` 的 WIN 常量跟着变」之上。改不动时后面的断言会按**本机平台**
  全绿。补一条自检：模拟生效 + `exeName('probe')` 对得上目标平台。反向验证时把模拟注释掉，它立刻
  报 9 处问题、首两条正是「模拟没生效」。

**测试**：`launcher.mjs` 69 → 78 项、`client.mjs` 7 → 11 项、`bridge.mjs` 新增半开连接与排队超时两组、
`platform-sim.mjs` 三平台自检。变异验证两条新用例确实会红：把 `busyBlocks` 换回
`busyStack.length > 0` → `test/client.mjs:421` 的 `assert.notEqual(reload.disabled, true)` 失败；
把 `reloadIfClean` 换回无条件 `load()` → 草稿断言 `actual: ''`、`expected: 'ollama serve --numa'` 失败。
全套回归 17 个套件（12 unit + 三平台 sim + run-sim + panel-host）全部 exit 0。

### 第二轮审查之后的 8 处接缝

审查报告见仓库根的 `代码审查报告-v0.5.7-第二轮.md`。那一轮把第一轮修完的代码当审查对象，
新找出 6 条「修复本身引入的接缝」（R 系列）与 30 条仍未修的老问题。作者的选择是**只修 8 条、
避免引入更多新问题**——C3、C8、L9、L11、C9–C17 与结构性延后的 C4/T2/D4/L6 都明确不动。
8 条全部落码并各自配了回归。

**① Windows 上不核对 pid 就强杀（P2）。** `stopProcess` 的核对段原本是
`if (expected.length > 0 && (typeof input.readCommand === 'function' || platform !== 'win32'))` ——
Windows 天然不满足这个条件，于是 `expectedCommand` 在 Windows 上**永远不生效**。后果是：面板记录的
pid 被系统复用了（重启后尤其常见），「停止」会去杀一棵完全无关的进程树。现在补了 win32 分支：
`readProcessCommand` 走 `tasklist /FI "PID eq N" /FO CSV /NH`，新增 `sameImageName(expected, actual)`
（取末段、去 `.exe`、小写比对，任一侧空则放行），不匹配就返回「pid 被复用了，不动它」。

**② bridge 的三个选项在挂载期就固化（P2）。** `minGapMs` / `trustedHosts` / `trustedPeers` 原来在
`ctx.inject` 的回调里求值一次就进了闭包，面板把 `bridgeThrottleMs` 从 800 改成 100、把某个主机加进
`trustedHosts`，**看起来保存成功、实际不生效，而且没有任何提示**。改成传 thunk（`() => …`），
`makeBridgeRoutes` 里新增 `readOption` / `resolveGap` / `trustedSet`，三者每次请求现取。
**这处第一版写错过一次**：把「取一个值」改成「取一个取值函数」时顺手把类型校验也换成了更宽松的
`Number.isFinite(Number(raw))`，而 `Number(null) === 0`、`Number('') === 0` ⇒ 一个 `null` 配置被当成
「显式关掉节流」，等于把节流整段关掉。被 `test/bridge.mjs` 第 8 组当场抓住，改回只认真正的 number。

**③ 只读态下输入框照样能改（P2）。** `state.writable === false` 原来只渲染一句「当前不可写」的提示，
输入框本身不 `disabled`——用户能把一屏改完，点保存才报错，改动全丢。现在把 `readOnly` 下沉到
13 处 Panel 级控件与 `AdoptBox` / `ImportBox` 的 15 处按钮（共 15 处 `disabled: readOnly === true`），
保存按钮是 `blocked('save') || readOnly`。

**④ `contextWindow` 没有 512 下限（P2）。** `adoptPanel` 里是 `Number(input?.contextWindow) || 65536`，
而 `planLaunch` 的规则是 `>= 512 ? floor : 65536`。填 1–511 时预检按 1–511 估、实际按 65536 起，
预检放行了一个装不下的模型。改成同一条规则（`Number.isFinite(raw) && raw >= 512 ? floor : 65536`）。

**⑤ 宿主换一句文案就整轮裁剪抛错（P3）。** `applyRestrict` 里 `if (listed === null) throw error`——
正则对得上宿主现在的 `unknown global tool(s) "x"; known global tools: [...]` 文案，但宿主哪天改一句话，
整轮裁剪就抛错。改成 `report(...)` + `return undefined`：降级为「本轮不裁剪 + 一条报告」。

**⑥ 日志尾部从半个汉字开始（P3）。** `readLogTail` 取末 N 字节后直接 `toString('utf8')`，切在多字节
字符中间时首字符是 U+FFFD。现在先跳前导续字节（`(buffer[skip] & 0xc0) === 0x80`，最多 4 字节），
返回的 `bytes` 是 `read - skip`。

**⑦ WorkBuddy 的 build 号按字典序挑（P3）。** `builds.sort()` 没有比较器，`b9999` 会压过 `b11012`，
于是「挑最新」挑到旧的。改成 `localeCompare(b, 'en', { numeric: true })`。

**⑧ `joinPath` 的 `..` 没有根保护（P2）。** `if (segments.length > 0) segments.pop()` 在
`joinPath('C:/models','..','..')` 上会一路弹到空串。现在认根：只有盘符算一格（`rootSegments`，
POSIX 的前导斜杠是 leading、不进 `segments`），`..` 到根就停。顺带保证 `joinPath('C:/models','..')`
得 `'C:/'` 而不是 `'C:'`（后者在 Windows 上会被当成「C 盘的当前目录」而不是盘根）。

**测试**：`launcher.mjs` 78 → **81** 项、`portable.mjs` 37 → **38** 项、`client.mjs` 11 → **13** 项、
`bridge.mjs` 新增第 11 组「配置改成函数后，改完下一条请求就生效」10 条断言（含 thunk 抛错时退回默认
800ms 且不抛 500）。`npm run verify` **1373 ✓ / 0 ✗**（第一轮记录 1309）。
反向验证：L12 去掉 win32 核对段 → 「pid 复用成 chrome.exe」用例变红；C5 去掉 `readOnly` → 「只读态下
输入框全是灰的」变红；D5 把 thunk 换回值 → 第 11 组变红。

### 跨设备环境核验（发版前最后一遍）

8 条修完之后又按「换一台机器还成不成立」重扫了一遍：现代 API 面（无 `toSorted`/`Object.groupBy`/
`import.meta.dirname` 之类，`engines.node >= 20` 站得住）、内置模块全走 `node:` 前缀、硬编码平台路径
全部落在 `WIN`/`MAC` 三元分支内。另外查出**两处真的只在别的机器上才会踩到**的问题：

**⑨ `.cmd` / `.bat` 包装器让「停止」永久失效（P1）。** `runDetached` 里
`needsShell = platform === 'win32' && /\.(cmd|bat)$/i.test(commandText)` 会走 `shell: true`，
真正被 spawn 的是 **`cmd.exe`**、pid 也是 `cmd.exe` 的；而调用侧登记的是 `plan.command`
（那个 `.cmd` 路径）。第 ① 条新加的 `sameImageName` 拿 `pnpm.cmd` 去比 `cmd.exe` 必然不等 ⇒
每次点「停止」都报「pid 被复用了，不动它」，后端杀不掉——第一轮的 P0 换了个壳复活，而且只在
把 `launchCommand` 填成包装器的用户身上出现（README 明确支持 pnpm/npx 这类写法）。
现在 `sameImageName` 把 `cmd`/`cmd.exe` 认作「可能是任何 `.cmd`/`.bat` 的包装器」，
但**只对 `.cmd`/`.bat` 期望值放行**：期望 `llama-server.exe`、实际 `cmd.exe` 时照旧拦。

**⑩ UNC 路径被压成单斜杠（P2）。** `joinPath` 只留一个前导斜杠，
`\\\\NAS\\share\\models` → `/NAS/share/models`：变成当前盘根下的路径，扫描结果就是
「一个模型都没有」且**不报错**；`..` 还能一路退到 `/`。而 README 给的用法正是「用环境变量指
自己放 gguf 的目录」，网络盘很常见。现在 `//server/share` 两段先摘出来当根，
`..` 退到共享名就停，两种写法（`//` 与 `\\`）归一后同一条路径。

**测试**：`launcher.mjs` 81 → **84** 项（`.cmd` 放行 / `.bat` 放行 / 期望 `exe` 遇到 `cmd.exe` 仍拦），
`portable.mjs` 38 → **39** 项（UNC 七条断言）。全套 `npm.cmd run verify` **exit 0**，日志 `✓` 共
**1385** 条、无 `✗`。

### 文档重写

代码修完之后，README 已经和实际行为脱节得比较厉害：1336 行里大半是历史排查过程与逐条参数推导，
新用户找不到「这东西解决什么问题」「装完怎么确认它真在干活」。重写成 368 行，顺序改成
**一句话定位 → 痛点 → 裁了哪四面 → 怎么装 → 怎么确认生效 → 四种后端怎么接 → 配置参考 → 面板 → 七个坑**。
删掉的是过程记录（那些留在本文件的 0.5.0–0.5.7 段落里），保留的是「照抄就能跑」的命令与默认值。

`package.json` 的 `description` 原来是英文长句，改成中文一句说清「本地模型 + 按 provider 裁剪工具白名单」；
`keywords` 从 8 个补到 10 个（`dsh` / `dsh-plugin` / `deepseek-harness` / `local-llm` / `llama.cpp` /
`ollama` / `vllm` / `lm-studio` / `context-window` / `prompt-trim`），去掉 `prompt-engineering`
（那是方法论词，不是检索词）。`test/publish.mjs` 不校验这两项，所以文案可以自由改而不用动测试。

## [0.5.7] - 2026-11-26

一句话：**对 v0.5.6 做了一轮纯逻辑复审，又挖出 3 个 P0、28 个 P1、14 个 P2 —— 它们的形状高度一致：把「我不知道」压成了「正常」，或者同一件事在两处各写一遍、只改了一处。**

这一版没有新功能，全是修错。旧报告列过的 13 条 P0 逐条复核后确认已经修对（判定方式、清理时机、失败传播都对得上），
所以下面只写这轮**新发现**的。复审报告见仓库根的 `代码审查报告-v0.5.6-逻辑复审.md`。

### P0：会悄悄做错事的三处

**① 面板在「不是自己那一栏」的渲染路径上白屏。** `client.js` 里 `refreshStatus` / `scanModels` /
`runDelete` / `runAdopt` 四个 `useState` 挂在 `if (!mine) return null` **之后**。React 的规矩是
同一次渲染里 hook 数量不能变：先渲染「有权限」那一支（hooks 全建），再渲染「没权限」那一支
（提前 return，hook 少了）—— 报 `Rendered fewer hooks than expected`，整块面板直接消失，
而且**只有切过一次 provider 才会触发**，所以开发时很难撞上。四个 hook 全部上移到 early return 之前。

**② `provision` 的三态被压成两态。** 这个字段有三种值：`true`（自动配）、`false`（别动）、
`{ endpoint, provider, displayName }`（照这个对象配）。面板 `applyValues` 里写的是
`provision: values.provision !== false`，对象被转成 `true` 之后**再保存一次，用户手写的
endpoint / provider id / 显示名就永久丢了**，而且面板上没有任何输入框能把它填回来。
改成存原值（`provisionRaw`），`buildPatch` 里按 `=== true` 判断，对象原样写回。

**③ `shell: true` 启动后端时命令拼接可被注入。** `runDetached` 在 `needsShell`（`.cmd` / `.bat`、
或用户显式要求 shell）时把 `[command, ...args]` 交给 `cmd.exe`。这条路原来是裸拼字符串：
路径里有空格就断，`&` `|` `^` `%` 会被当成命令分隔符执行。**这里选择拒绝而不是转义** ——
`cmd` 没有能表达引号的转义序列，转义边界比「重写一遍命令行」更难测；所以含
`& | < > ^ % ! "` 或换行的参数一律 `return { ok: false, error: '拒绝用 shell 启动：…' }`，
并在非 shell 路径上给 `command` 补引号（原来只给 args 补，含空格的 `C:\Program Files\…` 会被 spawn 成 cmd.exe 的 pid，还被判成功）。

### 同一件事两处实现，其中一处忘了同步

这是上一轮报告 §7.2 已经点过的病根，这一轮又抓到四处：

- **端口解析**：`lib/launcher.js` 与 `client.js` 各有一份 `portOfBaseURL`。`lib` 那份手写正则
  遇到 `http://[::1]:8080/v1` 返回 0（正则首分支 `[^/:?#]+` 先赢，只吃到 `[`），遇到
  `http://user:pw@h:8080` 返回 80。两份都改成 **WHATWG `URL`**：IPv6 字面量、userinfo、
  非法端口三种写法一起修好。面板侧那份原来更糟 —— `String(baseURL).replace(/^.*:(\d+).*$/, '$1')`
  会把 `http://h:11434/v1` 解析成 11434 但把 `http://h/v1` 解析成整串。
- **删 provider 时的清理**：`deletePanel` 有 `onlineCache.delete` / `baseUrlCache.clear` /
  `routes.delete` / `planAll` 四件事，`reconcilePanel` 的 remove 分支只有前三件 —— **漏了
  `routes.delete`**。`dynamicRoutes` 只增不减，于是对账删掉的 id 仍然被 `isLocalRoute` 判为生效路由，
  下一轮裁剪继续按「本地」处理一个已经不存在的 provider。
- **`checkModelFit` 的入参**：`adoptPanel` 传 `loadMode`，`modelsPanel` 不传 ⇒ `anonymous` 恒 false，
  列表页永远按 mmap 语义算（只 warn 不 risky），与采纳页口径不一致。`modelsPanel` 改成
  `(input = {})` 并透传 `loadMode`，面板扫描时带上当前选中的加载方式。
- **`bridge` 的重活表**：`save` 会写整条 `providers` 数组，却没进 `HEAVY_ROUTES`（既不参与 gap 节流也不串行）。
  加进去；并发写原本靠 `revision` CAS 兜住，那属于「靠下游兜底」，不该当成源头不并发。

### 兜底方向反了

`|| 默认值` / `Number.isFinite` / `match` vs `matchAll` 这几件套，错的方向都是「宁可给个错的数，也不说没有」：

- **`--help` 参数能力**：`parseHelpFlags` 的短参正则写的是 `-[a-zA-Z]`，只认一个字符 ⇒ `-ngl`（老版
  llama.cpp 的分层数）、`-np`（并行槽）这类多字符短参**永远认不出**，`keepFlag` 判定「引擎不支持」
  就把用户配的参数**悄悄丢掉**。正则放宽到 `-[a-zA-Z][a-zA-Z0-9-]*`，并把「同一个参数的不同拼写」
  收进 `FLAG_ALIASES`（`--n-gpu-layers` ↔ `--gpu-layers` ↔ `-ngl`、`--ctx-size` ↔ `-c`、
  `--n-predict` ↔ `-n`、`--parallel` ↔ `-np`），下发时用引擎自己 `--help` 里出现的那一种。
  **保留参数却拼错名字，比丢掉更糟** —— 引擎会静默忽略，跑起来的是个默认配置。
- **`--help` 探测失败不该进缓存**：`if (flags) helpCapsCache.set(...)` 对 `null` 也是 falsy 所以看起来没事，
  但原代码是 `helpCapsCache.set(cacheKey, flags)` 无条件写 —— 一次超时就把「我不知道」缓存成永久结论，
  之后这个二进制再也不会被重新探测。改成 `if (flags !== null)`。
- **KV cache 字节数**：`estimateKvBytes` 的 `bytesPerElement` 默认 2（f16），而 `llamaCppAutoArgs` 给
  现代引擎默认下的是 `--cache-type-k/v q8_0`（约 1.06 字节/元素）。**预检按 f16 算、启动按 q8_0 跑**，
  两套口径差近一倍，结果是一边虚报 risky、一边漏报。新增 `KV_CACHE_BYTES` 表（f16/fp16/bf16=2、f32=4、
  `q8_0`=34/32、`q8_1`=36/32、`q5_1`=24/32、`q5_0`=22/32、`q4_1`=20/32、`q4_0`=18/32、`iq4_nl`=18/32），
  并把 `cacheType` 从 `planLaunch` 一路透到预检。**显式 `bytesPerElement > 0` 仍然优先，默认值仍然是 2**
  （有测试钉着 1073741824 这个数，不能动）。
- **AMD 多卡只算第一张**：NVIDIA 分支用 `matchAll` 累加，AMD `rocm-smi` 分支用单次 `match` —— 双卡机器上
  显存只按一张卡算。改成 `matchAll`。
- **数字型入参**：`Number(x) || 默认值` 挡得住 `0` 和 `NaN`，挡不住**负数**（`port: -1` 会一路传到 `fetch`）
  和**字符串**（`Number.isFinite('1500')` 是 `false`，`waitMs: '1500'` 直接回落默认）。`port` 判 1..65535、
  `ctx` 判 `>= 512`、`alias` 判 trim 后非空、`waitMs` 先转数字再判 `> 0`。

### 「我不知道」被压成「正常」

- **单模型兜底猜一个用**：`adoptPanel` 里 `pickModel(...) ?? (liveModels.length === 1 ? liveModels[0] : undefined)`。
  端口上只跑着**别人**的模型时，`pickModel` 正确地返回了 `undefined`，然后这行兜底把 A 文件注册成 B 模型 ——
  而同一个函数的错误文案正写着「别猜一个用 —— 先确认这个文件喂给了正确的后端」。兜底删掉。
  顺带把「端口从哪改到哪」写进 `portNote`：改过口却没起得来时，用户需要知道它试过哪个。
- **端口改口硬编码 8090**：`portConflict` 时直接 `port = 8090`。若 8090 上正跑着别的引擎，
  `launchPanel` 的 `before.ok` 为 true，直接 `already: true` **复用别人的后端**。新增
  `freePortFor(8090..8099)`：逐个探测，没人应答 → 用；应答且模型对得上 → 也用；应答但模型不对 → 跳过；
  全占则返回 0 并报「8090–8099 全被占用了…别让面板去借别人的后端」。
- **`killTree` 恒返回成功**：约定改成「成功 = `undefined`，失败 = 原因字符串」。原来恒返回 `''`，
  调用方没法区分「没发过信号」和「发了并且成功」。Windows 分支把 `taskkill` 的
  `/not found|没有找到|找不到|no running instance/` 视为成功（进程本来就不在了，不算失败）。
- **GGUF 截断不挂标记**：读到一半抛异常时 `kv` 里已经有前面解析出来的键，catch 里直接 `return kv` ⇒
  一个**半截**的 GGUF 头被当成完整结果用（真名、量化、上下文窗口全是前几项的）。改成挂一个
  `partial: true`（不可枚举，不影响 JSON）。
- **缺片的分片组整组消失**：`scanLocalModels` 原来无条件 `if (index > 1) continue`，只要第一片丢了
  （下载中断、只下了后几片）整个模型就从列表里**消失**，用户看到的是「磁盘上什么都没有」。新增
  `scanShardGroup` 返回 `{ lowest, present }`，从最低的那片开始认，并给模型挂 `shardMissing: true`。
  同时「这一组算多大」从「有 count 片就报全量」改成「1..count 全在才报全量，否则只报自己那片」——
  **低估只报一片会让人去查目录，高估报全量会让人以为装得下**。
- **`raceWithDeadline` 的同步抛逃逸**：`raceWithDeadline(input.probe(), left)` 在调用**之前**就求值了
  `probe()`，它同步抛出的异常直接冒到外层，超时机制完全没参与。首参改成 thunk，在 `try` 里求值。

### 面板：说假话的地方

- **停止被渲染成「已拉起」**：`launch` 与 `stop` 共用 `setLaunchResult`，而文案写死「已拉起」。
  新增 `actionResultText(result)`，按 `result.action` 选文案，catch 分支也带 `action`。
- **失败原因被吞**：`attempts` 渲染的是 `item.error`，服务端塞的字段叫 `reason` ⇒ 每一行都是空的。
  改成 `${item.reason ?? item.error ?? ''}`。
- **「已保存」被自己抹掉**：`save()` 里 `await load()`，而 `load()` 末尾 `setMessage(null)` ——
  保存成功的提示活不过一个 await。`load` 加 `{ keepMessage: true }` 选项。
- **重扫覆盖用户草稿**：`runImport` 成功后无条件 `applyValues` 回填，用户正在改的东西被冲掉。
  抽出 `normalizeDraft` / `draftSignature`，导入后比对签名，dirty 时只 `refreshStatus` 并提示
  「面板上有没保存的改动，没敢覆盖你的草稿」。
- **对账一点就删**：`reconcile` 现在两段式 —— 先 `apply: false` 拿 actions 预览，有 remove/prune 时
  按钮变「确认对账」，第二次点击才 `apply: true`。删配置这种事不该一次点击完成。
- **`align` / `test` / `reconcile` 的结果画在页面另一头**：原来全塞进 `importResult`，渲染在导入区下方。
  新增独立的 `providerResult` 状态，渲染在 provider 表正下方。
- **重活请求没有超时**：`call()` 用 `fetch` 裸等，一次 `import` 卡住就永远转圈。加 `AbortController`：
  `HEAVY_ROUTES`（与 `lib/bridge.js` 同名同步）10 分钟，其余 30 秒，超时抛 `error.timeout = true` 并提示
  「N 秒没有回应，已放弃等待（…重活可再点一次，别连点）」。
- **删除的确认态永不过期**：`ProviderList` 的 `pending` 只有真删时才清空，几分钟后再点同一个「删除」
  直接删掉。进入确认态起 4 秒 `setTimeout` 复位，unmount 时 `clearTimeout`。
- **测试占位画成绿色**：`test()` 的「正在发一条真实请求…」用 `ok: true`，先绿后红来回闪。
  占位改 `ok: undefined`，渲染层走 `S.hint`。
- **keep 清空的语义被反转**：文本域清空 → 服务端 `keep.length === 0` 回落 `DEFAULT_KEEP`。
  也就是说「清空 = 一个都不保留」实际是「用默认白名单」。hint 改成明说，服务端注释同步。
- **删掉的模型还留在采纳框里**：重扫后 `modelPath` 保持不变（`if (prev.modelPath !== '') return prev`），
  `chosen` 变 `undefined` 但按钮 `disabled` 只看 `form.modelPath === ''` 仍可点，点下去发一个不存在的路径，
  服务端回「这个文件不是 GGUF，也不是 Ollama 的模型」—— 完全误导。重扫后核一遍路径还在不在。
- **端点 / provider id / 显示名只能在 yml 里手写**：对象形态的 `provision` 面板上没有入口，
  P0-B 那个丢数据的 bug 对普通用户就是不可恢复的。补三个可选输入（留空 = 自动）。

### P2：边界与体验（14 条）

这一档不改变正常路径的行为，但都会在边缘上误导人：

- **`unknown` 不吭声**：`fit.level === 'risky'` 只拦 risky，内存/显存探测全失败时（CI、容器、`totalmem` 返回 0）
  直接放行且**一个字都不说**。保留放行（unknown 不该阻塞），但面板加一行灰字「没能探测内存，这次不做预检」。
- **`localhost.` 尾点**：`http://localhost.:11434/v1` 判 `false`，而 `http://127.0.0.1.:11434/v1` 因为 `URL`
  自己归一成 `127.0.0.1` 判 `true` —— 同一类写法两种结论。`hostname.replace(/\.$/, '')` 后再判。
- **`whichOnPath` 不读 `PATHEXT`、不试 cwd**：写死 `['', '.exe', '.cmd', '.bat']`，`.com` / `.ps1` / 自定义后缀
  找不到；只看 `PATH`，当前目录里的 `llama-server.exe` 也找不到。改成读 `PATHEXT` 并追加 `process.cwd()`。
- **`trustedPeers` 是恒空集**：`isBridgeRequestAllowed` 里「非回环对端也放行」那条分支永远走不到，
  而只配 `trustedPanelHosts` 在局域网里也不够（Host 放行了，TCP 对端还是 192.168.x.x，第 ① 道闸照样拒）。
  新增 `trustedPanelPeers` 配置项（默认空 = 只认回环）。
- **「交回后端模板」静默无效**：`buildProfile({ chatTemplateKwargs: null })` 只是**不写** `compat`，
  而 `settings.update` 走 `mergeLayers`（缺键 = 不动）⇒ 上次写的 `compat.chatTemplateKwargs` 永久残留。
  注释还把清理责任推给一个**不存在**的 `clearStaleCompat()`（全项目只有两处注释提到它）。现在真写了：
  读回 profile、`delete compat.chatTemplateKwargs`、空了就 `delete compat`，再 `update`；import 路径同样调用。
- **`reserveMb` 只有下限没有上限**：配成 `999999999` → 预留量算成 1e15 字节 → 之后每个模型都判 risky。
  夹到 256 GiB（`RESERVE_MB_CAP`），与 `launchTimeout` / `smokeTimeout` 的夹法一致。
- **挑模型没有解释**：全目录按体积最大挑（`[pick-largest]`，`local_model.gguf` 优先）。同一个目录里放了多个模型时，
  选中哪个完全取决于体积，而且**没有任何地方说「我挑了哪个、为什么」**。`planLaunch` 的返回带上
  `picked: { path, reason }`，面板显示出来。
- 另有 4 条同类（`pickModel` 报错文案不带用户写的 `wanted`、`keep` 提示、重扫重置、`test` 占位色），
  修法同上，不再逐条列。

### 测试

- `test/launcher.mjs` +104 行：shell 元字符拒绝、`command` 引号、`FLAG_ALIASES` 四种拼写、
  `KV_CACHE_BYTES` 逐类型、`matchAll` 双卡、缺片回落、`killTree` 返回值、`waitMs` 字符串、`PATHEXT`、`localhost.`。
- `test/panel.mjs` +62、`test/panel-host.mjs` +31、`test/legacy.mjs` +35、`test/provision.mjs` +6：
  端口解析 IPv6/userinfo/非法端口、`freePortFor` 三档、对账的 `routes` 集合、`clearStaleCompat`、
  重扫重置、keep 清空文案。
- 新增 `test/bridge.mjs`（**此前节流一行测试都没有** —— `test/panel-host.mjs:226` 的注释写着
  「节流本身另有用例单独验」，而那个用例从来没存在过，P1-17 的 FIFO 修复只在临时探针里验过）。
  它直接造 `makeBridgeRoutes()` 而不走 `apply()`，因为要验的正是「同一把锁上的并发」：
  5 个并发 `probe` 峰值必须是 1 且各拿各的结果（修前峰值 4）、`describe` 这类纯读不许排队、
  `minGapMs` 填 -5 / NaN / '800' / null 一律回落到 800ms、填 0 只关间隔不关排队。
  顺带把 `bridge.js` 里只有集成测试顺带碰到的语义钉住：GET 405、跨站 403、DNS rebinding 的
  Host 403、非回环对端 403、坏 JSON 400 / 超 256KB 413 各自带稳定 code、路由抛异常回 500
  且**不把异常原文回给客户端**、异常之后锁还得还回去。
- 变异验证：把 `portOfBaseURL` 换回手写正则、把 `FLAG_ALIASES` 拆掉、把 `routes.delete` 删掉、
  把 `releaseLock` 换回「一次唤醒所有等待者」，对应的用例立刻变红 —— 断言确实盯着这些 bug。
- `npm run verify` **1309 ✓ / 0 ✗**（0.5.6 是 1253）。
## [0.5.6] - 2026-11-17

一句话：**判「这是不是本地端点」以前是拿正则 match 整串 URL，两个方向都在错 —— 其中一个是误判。**

### 误判（危险的那一侧）

`LOCAL_HOST_PATTERN` 是 `^https?://(?:127\.0\.0\.1|localhost|…)`，对整串 URL 做前缀匹配。
于是下面这些**公网地址**全被当成本地：

```
http://localhost.attacker.com/v1      → 命中 localhost
http://localhost-evil.com/v1          → 命中 localhost
http://127.0.0.1.attacker.com/v1      → 命中 127.0.0.1
http://localhost@attacker.com/v1      → 真实 host 是 attacker.com
```

后果不是「少裁一点」，而是**云端请求被裁掉七成提示词**（42K→9K、169 个工具→12 个、
schema 13.5K→10.6K），面板还高高兴兴显示「已裁剪 78%」。用户只会看到云端模型突然
不会调工具了，完全不知道是自己某条 baseURL 的域名前缀撞上了 `localhost`。

### 漏判（另一个方向）

只写了 `127.0.0.1`（不是 127/8）、没有 IPv6 ULA、没有 mDNS、没有 CGNAT：

| 地址 | 以前 | 现在 |
| --- | --- | --- |
| `127.0.0.2` / `127.1.2.3` | ✗ | ✓ |
| `100.101.102.103`（Tailscale） | ✗ | ✓ |
| `169.254.1.5`（链路本地） | ✗ | ✓ |
| `[fd00::5]` / `[fe80::1]` | ✗ | ✓ |
| `macbook.local`（mDNS） | ✗ | ✓ |
| `gpu-box`（单标签主机名） | ✗ | ✓ |

### 改法

`lib/status.js` 里改成**先 `new URL()` 解析出 hostname 再判**（新增 `hostOf` /
`looksLocalHost` / `looksLocalUrl` / `looksLocalName` 导出）：

- 回环整段 `127/8`、私有 `10/8` `192.168/16` `172.16–31/12`、链路本地 `169.254/16`、
  CGNAT `100.64/10`、`0/8`；
- IPv6 `::1` / `::`、ULA `fc00::/7`、链路本地 `fe80::/10`、IPv4-mapped `::ffff:x`；
- `host.docker.internal` / `host.containers.internal` / `gateway.docker.internal`；
- `.local` / `.internal` / `.localhost` 后缀，以及单标签主机名（公网 DNS 里不存在）。

`new URL()` 顺手解决 userinfo 那条：`http://localhost@attacker.com/v1` 解析出的
hostname 是 `attacker.com`，不是 `localhost`。

### 判定顺序也改了：有地址就以地址为准

以前 `isLocalProvider(id, baseURL)` 是「地址命中 **或** 名字命中」。`openrouter-llama-3`
这种云端 provider 名字里带 `llama`，会被判成本地。现在有 baseURL 就只看地址，
名字只在没有地址时兜底。

### 两份正则收敛成一份

`lib/index.js` 里原本复制了一份 `LOCAL_HOST_PATTERN` / `LOCAL_NAME_PATTERN` 各自演化
（`lm-studio` 在其中一份里写了两遍）。现在只有 `lib/status.js` 一份真值源，
`lib/index.js` 直接 import —— 否则「面板说这是本地」和「要不要裁剪」会用两套判据。

### 名字白名单补上新后端

`mlx` / `llama-cpp` / `llamafile` / `localai` / `xinference` / `ktransformers` /
`oobabooga` / `textgen` / `aphrodite` / `exo`。封闭枚举注定追不上新后端，所以地址判定
才是主路，名字只是没有 baseURL 时的兜底。

### 新成因：`route-excluded`

地址明明是本地，但 `routes` 写了别的名字（或 `autoDetectBaseURL: false`）把自动识别
关掉了。以前面板只说「未裁剪」，用户会去翻 `dropSections`（方向完全错了）。现在
`lastSkipReason` 会区分这两种，面板文案直接告诉他「把 routes 留空就按地址自动认」。

### 测试

- `test/panel.mjs` +6 组（97 项）：误判四例、回环整段 / CGNAT / 链路本地、IPv6 与 mDNS、
  新后端名字、以地址为准、`route-excluded` 文案。
- `test/autodetect.mjs` +2 个云端 fixture（`cloud-lookalike` / `cloud-userinfo`）：
  名字和主机名都像本地，必须原样放行。
- 变异验证：把 `looksLocalUrl` 换回旧正则，`cloud-lookalike` / `cloud-userinfo`
  两条立刻变红 —— 断言确实盯着这个 bug，不是假绿。
- `npm run verify` **1253 ✓ / 0 ✗**。

## [0.5.5] - 2026-11-14

一句话：**模型删了，provider 也得跟着消失 —— 以前两边根本没人在对账。**

`ollama rm qwen3:14b` 之后，配置里那条 `- id: qwen3:14b` 会永远留着。0.5.4 让它不再骗人
（徽章变黄、表头说「N 个跟后端对不上」），但**擦掉它的动作还得你自己点**。而「点删除」这件事
要求你先意识到那条 provider 已经空了 —— 正是面板在帮你判断的那件事。

### 谁在纵容这个状态（三个原因叠在一起）

1. `ollama rm` 只删磁盘上的 manifest 与 blob，它不知道 DSH 存在；
2. 宿主 `listModels` 只要凭据不抛就返回 profile 里声明的模型，**不问后端**；
3. 插件的 `provision()` 开头是 `if (existing.length > 0) { …; return }` —— 有可达的本地
   provider 就整段跳过，只读不写，什么都不删。

所以「删除模型」这个动作在配置层完全不可见。0.5.5 补上的是这条链的最后一环。

### `planReconcile`：只做减法的纯函数

新函数 `lib/import-model.js` 的 `planReconcile({ declared, live })`，返回
`{ action: 'keep' | 'prune' | 'remove' }`：

- `removed.length === 0` → `keep`；
- `kept.length === 0` → `remove`（`models: []`，调用方据此删整条 provider）；
- 否则 → `prune`，`models` 只留活着的那些，**条目原样保留**（用户调过的 `contextWindow` /
  `maxTokens` / `reasoningEfforts` 不会被探测值覆盖）。

两条必须记住的判据：

- **`live` 必须是数组才动手。** `live === undefined` 与 `live === []` 是两件事：前者是「没问到」
  （探测失败），后者是「后端真的一个模型都没有」。混在一起就会在服务没起来的时候清空配置。
- **只减不增。** 同一个端点常常挂着多条 provider（`local-ollama`、`local-ollama-qwen3-14b`…），
  补模型会把后端全量模型塞进每一条，等于替用户改模型选择器。要「跟后端一模一样」请用「对齐」。

### `reconcilePanel`：三种情况一律不动

`POST /api/dsh-local-trim/reconcile`（第 15 条 bridge 路由），入参 `{ provider?, apply? }`，
`apply !== false` 即真写。跳过逻辑比动作逻辑更重要：

| 情况 | 行为 | 理由 |
| --- | --- | --- |
| 后端连不上 | skip | 探测失败 ≠ 模型没了 |
| 后端只报当前加载的模型（llama.cpp） | skip | 分不清「没装」和「没加载」 |
| provider 本来就没有 `models` | skip | 没什么可对账的 |
| 云端 provider | 不参与 | 没有「本机删了模型」这回事 |

第二条是这次最容易写错的地方。llama.cpp 的 `/v1/models` 只列当前**已加载**的那一个，
照它删模型会把「暂时没加载」当成「已经删了」。判据是 `probe.via === 'ollama'` 或
`backendFor(baseURL) ∈ {ollama, vllm, lmstudio}` —— 这几个后端会枚举全部已装模型。

全死时走 `unregisterProvider`（`settings.mutate` 的 `unset`），**不是** `update` 写一个空
`models` 数组：空 `models` 在 `llm-pi-ai` 里是配置错误，不是「停用」。

### 挂在哪：启动一次 + 一个按钮

- `provision()` 的 `existing.length > 0` 分支不再直接 return，先跑一次静默对账；
  配置里 `provision.reconcile: false` 可关。
- 面板表头加 **对账** 按钮（`counts.stale > 0` 时变黄），一次对全部本地 provider。
- 默认**不**在每次点灯时自动跑：点灯是 15 秒一次的只读探测，往里塞写操作会让「刷新面板」
  变成破坏性动作。

### 测试

- `test/panel.mjs` 加 7 条 `planReconcile` 纯函数断言（部分死 / 全死 / 后端多出来 / `live`
  为 `undefined` / `live: []` / `:latest` 归一 / `declared: []`）。
- `test/panel-host.mjs` 加第 22 组 17 条路由断言（含 llama.cpp 跳过、连不上不动、`apply:false`
  只算不改、全死走 `mutate unset`）。
- `npm run verify`：1169 → **1245 ✓ / 0 ✗**。
## [0.5.4] - 2026-11-14

一句话：**「在线」不再只表示端口能 ping 通，升级也不再被旧默认值卡住 —— 这两个毛病都是「看着没问题，其实在骗人」。**

起因是一张面板截图：一条 provider 写着「3 模型 · 2 个已不在后端」，右边却挂着绿色「在线 · 45ms」。
顺着查下去发现两个独立的语义错误，外加一个「配置升级不生效」的隐式 bug。

### 「在线」说的是能不能用，不是端口通不通

`lib/status.js` 里 provider 行的 `state` 原来在算 `missing` **之前**就定好了，只看
`check.ok === true`：

```js
const state = check === undefined ? { tone: 'muted', label: '未检测' }
  : check.ok === true ? { tone: 'good', label: `在线${ms}` }
  : { tone: 'bad', label: '连不上' }
```

后端答了 200 只证明「端口活着」。Ollama 对不存在的模型名也照样列自己的清单，所以
`ollama rm` 删掉权重之后，配置里那条 `- id: qwen3:14b` 没有任何东西会去清 —— 面板一直
显示「5 模型」，点进去每个模型都是 404，而徽章是绿的。`counts.online`（表头那个
「在线 N 个」）同样是 `online[row.id]?.ok === true`，同一个病。

现在把 `declared` / `live` / `missing` 的计算提到 `state` 之前，分三种话：

| 情况 | 徽章 | 文案 |
| --- | --- | --- |
| 声明全在 | `good` | `在线 · 45ms` |
| 部分不在 | `warn` | `在线 · 45ms · 2 个模型不在后端` |
| 全都不在 | `bad` | `端口通，但配置里的 5 个模型后端全没有 · 45ms` |

关键约束：**「探测没回模型清单」不能当成「后端没有模型」**。`check.models` 缺席时
（`Array.isArray(check.models)` 为假）仍返回 `good` —— 不知道 ≠ 没有。这条同时保住了
`test/panel.mjs` 里那批手工构造 `{ ok: true, ms: 12 }` 的用例。

表头 `counts.online` 改成跟行徽章同一套判据（`good` 或 `warn` 才算），否则会出现
「3 条 provider，表头说在线 3 个，其中一条红着」。

### 配置字段写进 profile 之后，新默认值对老用户永远不生效

这是最隐蔽的一条。`keep` / `dropSections` / `dropContexts` 三个字段一旦被面板保存过一次，
就会以「用户显式配置」的身份永久留在 `cordis.patch.yml` 里。插件读到的是一串名字，
**分不清那是用户真想要的、还是上一版默认值被固化下来的**。

于是 0.5.2 把 `DEFAULT_KEEP` 从 19 条改成 15 条（去掉 5 个 scoped 名、加上 `apply_patch`）、
0.5.3 从 `dropSections` 里删掉 `dsh-purge:anchor` —— 对升级上来的机器**一个字都没生效**，
而且没有任何地方会说这件事。

修法是 `lib/defaults.js` 里新增 `LEGACY_DEFAULTS`（0.5.1 与 0.5.2 两套真值），
`migrateLegacyList()` 在读到配置时判断「这串名字是不是某个旧默认值的变体」，
是就按当前默认值翻译，不是就原样不动。判据三条，缺一条就会误伤：

1. **出现旧默认值里没有的名字 → 用户自定义，不动。** 这是最重要的一条：加了东西的集合
   一定不是「旧默认值」，直接放过。
2. **删减超过两成 → 用户手工精简，不动。** 只删几条（比如本机那种从 19 条删掉
   `working_directory`，因为跟 `read_image` 同现会让某条免费通道 429）属于「顺手删的」，
   仍然认作旧默认值；删掉一半就是另一套东西了。
3. **翻译时保留用户的删减**：`next = 当前默认值.filter(name => !用户删过的)`。
   用户删掉的名字不会被新默认值「加回来」——那是在改用户的配置。

遍历顺序是**从新到旧**：0.5.2 的 `dropSections` 是 0.5.1 的真子集，正着找会先命中 0.5.1，
日志里就把版本号说错了（`test/legacy.mjs` 专门钉住这条）。

翻译只在读取时发生，配置文件本身不动。面板上会多一行橙色提示：

> 配置是 0.5.1 的默认值，已按当前默认值解释（点保存可以固化；改这两个框就按你写的算）

悬停能看到逐字段明细（补了哪些、丢了哪些、你删过的哪些保持不恢复）。

### 自检那两行是启动瞬间的快照，会说谎

`assemble 接管` 和 `dsh-purge（可选）` 两行在自检时同步算一次，而 `installTakeover()`
后面还有 `[800, 2500, 6000]` ms 三次重试（dsh-purge 可能比本插件晚就绪）。结果是日志里
写着「未装 / accessor-native」，而 bridge 实时返回 `accessor+purge-slot` —— 两处都对，
只是说的不是同一时刻。

现在启动那一行照实说「此刻未装（也可能比本插件晚就绪）」，并在 **6500ms 后复核一次**
（覆盖完三次重试）：结论变了才补一行 `复核：assemble 接管已生效（accessor+purge-slot，
启动时是 accessor-native）`，**没变就一个字都不说**。日志里多一行「还是老样子」只会让人
以为出了什么事。

### 顺带修掉：「连不上：连不上」

`checkPanel()` 把探测失败的原因写进 `online[id].error` 时读的是 `probe.attempts[0].error`，
而 `probeEndpoint()` 放进 `attempts` 的键叫 `reason`（`ECONNREFUSED` / `status 404` /
`no models listed`）。读一个不存在的键 → 永远是 `undefined` → 落到兜底字面量 `'连不上'`，
再被 `lib/status.js` 拼成 `连不上：连不上`。真机验证时面板上那条 llama.cpp 就是这么显示的，
这次一起修了：现在会说 `连不上：fetch failed` / `连不上：status 404` 这种真原因。
`alignPanel()` 里同一处读错键的地方也一并改了（它的文案是「后端连不上（…），配置没动」）。

### 升级注意

- 什么都不用做：旧默认值在读取时自动按新默认值解释，配置文件不动。
- 想把它固化下来（以后不再每次读都翻译一遍）：面板上点一次保存。
- 想保留原来那套：直接改面板里那两个文本框，改成什么就是什么。

## [0.5.3] - 2026-11-14

一句话：**dsh-purge 从「隐式前提」降级成「可选增强」，顺手堵掉一个「一处坏、全盘失效」的口子。**

0.5.2 把工具名和段名清单里的本机拟合清掉了，但漏了一条更深的耦合：整个注入面都写死在
`dsh-purge` 这个名字上。追问「dsh-purge 其实也是本机特殊环境」之后查下来，这条耦合里
**一半是真拟合、一半是必须保留的互操作契约**，得分开处理。

### 段名：装了沿用它的名字，没装用自己的

原来的代码两个方向都写死了 `'dsh-purge'`：

```js
if (sectionName === 'dsh-purge') { /* 换正文 */ }      // 按名读
keptSections.unshift({ name: 'dsh-purge', ... })        // 按名写
```

在一台从未装过 dsh-purge 的机器上，这等于**凭空造一个带第三方插件名字的段** ——
直接违反 `lib/defaults.js` 开头那条自定纪律（不写任何本机特有的插件名）。

但不能简单改名，因为装了的时候这个名字是**必要契约**，三条证据：

- `dsh-purge-community/lib/identity.js:333` `leadWithInject` 里
  `if (section.name === "dsh-purge" || section.name === CAPABILITY_SECTION) continue;`
  —— 只有这个名字的段被跳过，其余会被 inject 的 matcher 逐条剥离；
- 同文件 `:195` / `:660` / `:981` 都用精确名找段、定位插入点、决定是否原样保留；
- **宿主本身被 dsh-purge 打过补丁**：`@deepseek-ai/dsh-system-prompt/lib/index.js` 旁边
  留着 `index.js.dshpurge.bak`，`diff` 出来四处 `// [dsh-purge]` 改动，其中一处是
  complete preset 分支只保留 `name.startsWith("dsh-purge")` 的段 —— 换个名字，注入直接被砍掉。

所以改成**按机器决定**：`purgePresent()` 查 `globalThis.__dshPurgeHungPrompt` 和
`prompt.assemble` 上的 `ASSEMBLE_GUARD` slot，有就写 `dsh-purge`，没有就写
`local-trim:inject`。**读的时候两个名字都认**，热装/热卸 dsh-purge 时装配里残留的上一个
名字的段也能被接住。

### 段名改成前缀识别：它升级改个名，25K 正文就换不掉了

探针里有一个形态是「注入段叫 `dsh-purge:v2`」（dsh-purge 自己就用
`name.startsWith('dsh-purge')` 认段，它升级时完全可能这么改）。原来的精确匹配下，
这个形态只省了 3.4K（30042 → 26580）—— 段裁剪生效了，但那段 25K 原文一个字没换，
因为没认出来。

改成 `isInjectSection(name)` = `name === 'local-trim:inject' || name.startsWith('dsh-purge')`
之后，同一个形态 30042 → **1580**，和基线完全一致。

大小写不同（`DSH-Purge`）**不**被认成注入段，这是刻意的：宿主和 dsh-purge 都按精确大小写
匹配，放宽会把用户自己命名的段也吃掉。

### schema 面抛错会连累提示词面（一处坏、全盘失效）

`slimToolSchemas` 里量体积用的是裸 `JSON.stringify`：

```js
const before = list.reduce((sum, s) => sum + JSON.stringify(s ?? {}).length, 0)
```

循环引用抛 `TypeError: Converting circular structure to JSON`，深度几千层抛
`RangeError: Maximum call stack size exceeded`，BigInt 抛
`TypeError: Do not know how to serialize a BigInt`。异常穿出 `trimAssembly`，被外层的
`try { return trimAssembly(result, agent) } catch { return result }` 吞掉 ——
**提示词裁剪、注入替换、context 裁剪一起失效**，而面板只会说「未裁剪」。

实测（13 种极端装配形态）：改前循环引用 / 深度 3000 / BigInt 三种形态全部 27499 → 27499
原样返回；改后三种都正常裁剪，循环引用那条 27499 → **889**。

修法是三层：`schemaBytes()` 把 `JSON.stringify` 包进 try/catch（量不出来就返回 `null`，
统计整体跳过但照裁）、`slimSchema` 加 `WeakSet` 见集合防自引用（末尾 `delete` 掉，
同一个对象在兄弟位置重复出现不会被误判成环）、`slimToolSchemas` 把 `list.map(slimSchema)`
整体包一层 try/catch（爆栈时只放弃 schema 面）。

### 顺带清掉的死条目与文案

- `DEFAULT_DROP_SECTIONS` 里的 `'dsh-purge:anchor'` 删掉 —— 这个名字在
  dsh-purge-community 1.6.93 全树 0 命中，是 0.3.0 时按想象加的。`dshpg-capabilities`
  保留（`lib/capability-protocol.js:11` 真实存在）。
- 自检行从「`dsh-purge 已装（本插件在其外层收尾，无需改它源码）`」改成
  「`dsh-purge（可选） 已装 → 注入段沿用它的段名 / 未装 → 注入段用本插件自己的段名`」——
  原来的写法让陌生用户以为必须装。
- `lib/status.js` 的接管文案去掉 dsh-purge 字样，改成「内层访问器的 slot 已转发」。
- README 同步：注入面那一行不再点名 dsh-purge、自检样例跟着改、「已知边界」把
  「未安装时也能工作」改写成「可选增强，不是前提」并说明段名怎么选。

### 新增回归用例（`test/autodetect.mjs`，13 项）

- 段名带后缀 `dsh-purge:v2`：25K 原文真的被换掉 + 注入正文进了装配；
- 删掉 `globalThis.__dshPurgeHungPrompt` 后：用自己的段名、不凭空造 `dsh-purge` 段、
  注入正文照样写进去；
- 循环引用 / BigInt / 深度 3000 三种畸形 schema 各两条断言：**不拖累提示词裁剪**、
  **不拖累注入替换**。

`test/selfcheck.mjs` 的 `mkSections(withPurge)` 也修了：原来两种情况都放 `dsh-purge` 段，
导致「没装」场景根本测不到补段那条路。

**这 13 条都做了变异验证**（改回旧实现，确认断言真的会红）—— 第一版不是：

- 原本写的是「存在一个 `startsWith('dsh-purge')` 的段」，改回精确匹配后**仍然绿**。
  原因是认不出注入段时会额外 `unshift` 一个新的短段，`find` 照样找得到。
  改成断言「原文 `ZZZZZZZZZZ` 不在任何段里」之后才真的红（`段=["harness:identity","dsh-purge","tool:mindmap"]`）。
- schema 那 6 条也分别验证过：只回退 `schemaBytes` 的 try/catch → 循环引用与 BigInt 四条红
  （深度 3000 仍绿，因为它死在递归而不是序列化）；只回退 `list.map` 外面那层 → 深度 3000
  两条红。两层各挡一类，缺一层就有断言失去意义。
- `injectSectionName()` 改回恒返回 `PURGE_SECTION` → 无 dsh-purge 的三条全红。

验证：`npm run verify` → **1139 项 ✓ / 0 ✗**（0.5.2 是 1126）。

### 写进去的 provider 在模型选择器里一个都看不到

用户报「新会话里选不到本地模型，插件等于被悬空」。查下来是本插件自己挖的坑，而且是
**写配置时看着完全正常、只在选择器里空掉**的那类。

链路（宿主安装树里，一条链走到底）：

1. `dsh-api-session-controller/lib/types/catalog.js` 的 `buildModelCatalog()` 对每条 provider
   `await ctx.llm.listModels(id)`，末尾 **`.filter(group => group.models.length > 0)`** ——
   空模型组被**静默丢弃**，连 `failures` 都不进，所以界面上没有任何报错。
2. `dsh-llm-pi-ai/lib/index.js:2036` 的 `listModels()`：`resolveApiKey()` 抛
   `MISSING_CREDENTIAL` 时 `return []`。
3. `:3090` 的 `resolveApiKey()`：`const ref = profile.apiKeyEnv; if (ref === void 0) return void 0;`
   —— **不声明凭据引用才免鉴权**；声明了就必须解析到值，否则抛错。

而本插件 0.5.2 之前 `buildProfile()` 把 `apiKeyEnv: DSH_LOCAL_LLM_API_KEY` **无条件写进
profile**（理由写在注释里：pi-ai 在没有 credential 声明时不带 `Authorization` 头，
llama.cpp 会静默返回空 completion）。那个 ref 从来没有被赋过值，于是：
配置里三条 provider 全在 → `listModels` 全返回 `[]` → 目录过滤 → **选择器里一个本地模型都没有**。

修法（都不写死任何变量名 / 端口 / provider id）：

- `buildProfile()` 的 `apiKeyEnv` **去掉默认值**，只在调用方显式给了才写进 profile；
- 兜底改成 `headers: { Authorization: 'Bearer local' }`（`DEFAULT_AUTH_HEADER`）——
  pi-ai 的 `getClientApiKey()` 只要见到 `authorization` 头就返回 `"unused"` 放行，
  对不校验值的本地端点无害，正好补上原来那条「不带 Authorization 头」的理由；
- 声明了 `apiKeyEnv` 时**不再塞兜底头**（会和真 key 抢同一个头）；
- `apiKeyFromEnv()`（写死读 `DSH_LOCAL_LLM_API_KEY`）换成 `apiKeyForProfile(profile)`：
  按 profile 自己声明的 ref 走 `credentials` 服务、退回 `process.env`，没声明就不带 key；
- `provision.apiKeyEnv` 可配，显式给了才透传；
- **可见性**：`lib/status.js` 的 provider 行新增 `credential: {ref, configured, tone, label}`，
  凭据没值时给 warn「凭据 X 没有值 —— 模型选择器里会看不到这个 provider」，
  不再让人对着空列表猜。

新增用例 6 条：默认不带 `apiKeyEnv`、默认带兜底头、显式给了才写、声明凭据时不塞兜底头
（`test/provision.mjs` 4 条）+ 凭据三态（未配 / 已配 / 未声明，`test/panel.mjs` 3 条）。

**旧配置要用户自己动手**：已经写进 `cordis.patch.yml` 的 provider 插件不会去改，
那几行 `apiKeyEnv` 得删掉或给 ref 配上值 —— 面板会 warn 指出是哪一条。

验证：`npm run verify` → **1145 项 ✓ / 0 ✗**。

## [0.5.2] - 2026-11-14

一句话：**默认值不再拟合这台机器。** 起因是一个很自然的追问 ——「之前那些问题是不是因为
插件过分拟合本机环境了」。查下来 0.5.1 修的那三个 bug 都不是，但顺藤摸出五处确实只对
本机成立的默认值，其中一处会让新用户的小模型一直调不存在的工具。

### 内置注入正文点名了只有本机才有的工具（危害最大的一处）

`DEFAULT_INJECT` 的 `## 工具` 段原文写着：

```
- 找文件 `ops_glob`，搜内容 `ops_grep`，读片段 `ops_read_files`，精确读 `ops_inspect_local_file`
- 跑命令 `ops_bash`（bash 语法，不是 PowerShell）
```

这五个名字来自第三方插件 dsh-ops 的 scoped 注册，官方 `@deepseek-ai/dsh-tool-*` 里
**一个都没有**。这段正文会原样喂给本地小模型 —— 没装 dsh-ops 的机器上，模型会照着它调一个
永不存在的工具，一路失败到上下文塞满，用户看到的只是「这个模型真笨」。

现在改成按 `keep` 白名单**现渲染**：`defaultInject(keepNames)` 拿 `TOOL_GROUPS`（读取 /
修改 / 执行 / 流程四组，每组是 `[工具名, 中文短语]`）过滤出真的还在的工具，不在表里的白名单
名字追加成最后一行裸名单，一个都没留就输出「当前没有保留任何工具」。`DEFAULT_INJECT` 保留成
`defaultInject()` 的求值结果，老引用照样能用。

### `DEFAULT_KEEP` 里有 5 个写进去必然失败的 scoped 名

`ops_bash` / `ops_glob` / `ops_grep` / `ops_read_files` / `ops_inspect_local_file` 全都在
白名单里。但 `tools.restrict({ allow })` 只认**全局**工具名，宿主原话是
`Restrictions intersect; scoped registrations remain visible.` —— 也就是说 scoped 注册本来
就不受限制，写进 allow 既没用、又会让整批校验失败。实测本机的 `local-trim.log` 里靠
`applyRestrict` 从报错里抠名字剔除了 **81 次**，等于每轮都在交一次无意义的异常。

清掉这五个，补上官方有而白名单漏掉的 `apply_patch`（改文件的主力，比 `write` 整文件覆盖
省得多）。`DEFAULT_KEEP` 从 19 项变成 15 项，全部取自官方 `dsh-tool-*` 的注册名。

### `DEFAULT_DROP_SECTIONS` 里的 `tool:workflow` 是个永远不会命中的死条目

`dsh-tool-workflow` 的段名是模板字符串 `` `tool:${toolName}` ``（`toolName` 默认
`"workflow"`，可被配置改掉），整个安装树里 `grep -rlF "tool:workflow"` **0 命中**。留着它
只会让「我丢掉了这一段的 325 字符」这句话是假的。

顺手把 18 条按来源分成两组：官方 7 条（`ui:deliverable-file-references`、`app:web-surface`、
`tool:goal`、`tool:ralph`、`tool:session-query`、`tool:pty`、`harness:source`）和第三方 10 条
（装了什么才有）。以后有人问「这条为什么没用」，一眼能看出它属于哪一类。

### `routePlan()` 兜底成 `['local-qwen']`

`routes` 不是数组时（正常配置不会发生，默认是 `[]`），路由集合被塞进一个写死的 provider id。
那是某个 profile 里恰好存在的名字，换台机器就是一条永不命中的死路由，同时还顺手关掉了自动
识别。现在按「没给名单 = 空集合 + 走自动识别」处理。

### 后端候选表里「目录约定」压过了「官方安装位置」

`ollama` 的候选第一位曾是 `~/AI/ollama/ollama.exe`，`llama-server` 的第一位是
`workbuddyBinary()`（`~/.workbuddy/local-models/bin/<build>/`）。这两条都只是**某些人的目录
习惯**，不是任何安装器会写的位置：换台机器它们返回空，等于白排；两台都装了的机器上，被选中
的反而是那个非官方副本。

现在统一成「显式环境变量 → 平台标准位置 → 目录约定 → PATH 裸名字」，模型目录同理
（`~/AI/models`、`~/.workbuddy/local-models` 排到 `~/models`、`~/llama.cpp/models`、
LM Studio 数据目录之后）。**没有删除任何候选** —— 本机实测 `~/AI/ollama/ollama.exe` 是唯一
存在的那个（`%LOCALAPPDATA%\Programs\Ollama` 与 `Program Files` 都没有），删掉会让本机直接
扫不到后端。降权而不是删除，是这个改动的前提。

### 测试：让「scoped 名会被拒」这条路径真的被测到

`test/selfcheck.mjs` 原来用 `DEFAULT_KEEP` 冒充「宿主的合法全局工具集」：
`const known = new Set(DEFAULT_KEEP)`。于是 `ops_*` 在这套假宿主里永远是合法名字，
**「真宿主会整批拒绝」这条路径永远走不到** —— 这就是上面第二条能一路带到 0.5.1 的原因。

现在假宿主自带两份独立清单：`HOST_GLOBAL_TOOLS`（35 个官方全局名）与 `HOST_SCOPED_TOOLS`
（8 个 scoped 名），`restrict({ allow })` 只认前者、报错文案照抄宿主原文。另外新增「场景 3：
默认值普适性」8 条断言 —— 默认白名单不含 scoped 名、内置注入不点名白名单之外的工具、换
`keep` 后正文跟着收窄、`keep` 为空不炸、`DEFAULT_INJECT === defaultInject([...DEFAULT_KEEP])`。

`test/portable.mjs` 新增两条：目录约定必须排在通用位置之后（`~/.workbuddy` 在
`~/llama.cpp/models` 之后、`~/AI/models` 在 LM Studio 之后），以及每个后端的候选表最后一项
必须是裸命令名、显式环境变量必须排第一。

`test/autodetect.mjs` 的「routes 缺省」三条跟着语义改了：现在缺省走自动识别，
`local-qwen` 与 `ollama` 都该命中，云端仍放行。

### 发布到 npm：新用户不再需要 git

这一版同时发了 npm（`dsh-local-trim@0.5.2`），起因是排查「新用户从市场下载能不能装成功」时
发现了一条硬门槛：宿主对 `github:` 源会先跑 `git -c credential.helper= ls-remote -- <repo> HEAD`
探连通性，而 DSH 桌面端**不自带 git**。没有 git 的机器上这条路必失败，且两侧的报错都指错方向
（命令行说「add the exact key under `allowBuilds`」，市场说「找不到能用的 pnpm…退出码 9009」，
真实原因只是那句中文的「不是内部或外部命令」被归进了 `unknown`）。

改成 `dsh plugin add dsh-local-trim` 之后走 registry tarball，pnpm 不需要 git。实测干净 PATH
（无 git / 无 pnpm / 无 node，只用宿主自带的）→ exit 0、871 ms、`+ dsh-local-trim 0.5.2`，
boot 自检 11 行全绿。

> registry 里会多出一个 `0.0.0-stage`：npm 11 首次发布新包名时自动塞的 staged publishing 占位
> 存根（`"stub": true`，336 B）。`dist-tags.latest` 不指向它，装不到它，无害。用 Granular
> Access Token 删不掉（`E403 … may not perform this action`），要删只能去
> `https://www.npmjs.com/package/dsh-local-trim/v/0.0.0-stage` 点 Delete version。

市场条目不用改：`data/plugins/Leonlee114514__dsh-local-trim.yml` 里只写 url/name/category/description，
`npm` 与 `version` 由市场仓库的 `scripts/probe-npm.mjs` 从 registry 自动解析（它要求 npm 包里的
`repository` 指回同一个 GitHub 仓库，防抢名），每日 02:23 UTC 全量重探，所以最迟次日市场的安装
命令会自动变成 npm 那条。

验证：`npm run verify` → **1126 项 ✓ / 0 ✗**（0.5.1 是 1111）。

## [0.5.1] - 2026-11-14

一句话：**面板不再只念配置，它开始读后端。** 起因是一个真实场景 ——
`ollama rm` 掉两个模型之后，面板上半截照旧写着「5 模型 · 在线 46ms」，全是绿的。

### 「N 模型」原来数的是配置里的数组长度，和后端真实情况无关

`checkPanel` 点灯时其实已经把 `/v1/models` 的完整响应拿在手里了，但 `light()` 只留了
`{ok, ms, error}`，**`probe.models` 被直接丢掉**。于是面板能告诉你「这个端口通」，却答不出
「你配的那些模型还在不在」。而 Ollama 对不存在的模型名照样给 `/v1/models` 200，所以绿灯
从来不等于配置有效。

这版把探测结果留下来（15 秒缓存一起带上），和配置里声明的一条条对，算出三类差：

- **missing** —— 配置里声明了、后端此刻没有（`ollama rm` 留下的死声明）
- **extra** —— 后端有、配置里没注册（能直接导入的那种）
- **一致** —— 一声不响

判活用的是 `sameModel(a, b)`：归一化后相等。这条比看起来重要 —— Ollama 的 `/api/tags`
永远报带 tag 的全名（`nomic-embed-text:latest`），用户手写配置常省掉，不归一化会把每一条
都判成已删除，**全表飘红比不报还糟**。反过来 `models/qwen.gguf` 这种文件式 id 不补
`:latest`，否则 llama.cpp 那边全飘红。

颜色分两档是有意的：全死（`bad`）该删 provider，部分死（`warn`）该改配置。处置不同，
不该是同一个颜色。

顺带修掉一个**只在真机上才会炸的 bug**：`buildPanelStatus` 里写了
`declared.filter((value) => !hasModel(liveSet, value))`，而 `hasModel` **从来没被定义过**。
`node --check` 只查语法不查未定义标识符，所以这个 `ReferenceError` 要等面板真的拿到在线
模型才抛 —— 也就是用户的机器上，而不是测试里。现在 missing / extra 都走同一个
`sameModel`（并把它从私有改成导出，让面板与对齐共用一套判据，否则会出现「面板标红两条、
对齐只删一条」）。

### 「对齐」按钮：改成后端真的有的那份

`ollama rm` 删的是磁盘上的权重，`cordis.patch.yml` 里那条 `- id: qwen3:14b` 声明没有任何
东西会去清。原来只能逐条手动改，这版加了 `POST /api/dsh-local-trim/align`（第 14 条路由，
进 `HEAVY_ROUTES` 因为要打网络）。

`planAlign` 是纯函数，三条原则：

1. **活着的条目原样保留** —— 用户的 `contextWindow` / `maxTokens` / `reasoningEfforts` 是他
   自己的调参结果，对齐不是「重置成探测值」，只摘死记录、补新记录。
2. **判活跟面板同一套判据**（`sameModel`），见上。
3. **绝不产出空 `models` 数组** —— 一条 provider 0 个模型在 `llm-pi-ai` 里是配置错误，不是
   「不用它」。全都不在了就明确让人去删 provider。

`alignPanel` 里最关键的一条是：**探测失败直接返回、一个字节都不写**。探测失败和「后端一个
模型都没有」是两回事，混在一起会把整条 provider 的模型清空 —— 那是数据丢失。所以后端连不上
时返回的是「后端连不上（…），配置没动」。

写回走 `settings.update` 整条 profile 重写（`mergeLayers` 对数组是整体替换，所以新的
`models` 会原样覆盖旧的），写前带 `revision` 做乐观锁；成功后清在线缓存与 baseURL 缓存再
`planAll()` —— 不清缓存的话刷新面板还是旧红字。没有差值时返回 `changed: false`，一次
settings 都不写。

面板**不会自己改配置**。误把「后端没起来」当成「模型被删了」然后自动清空，比让用户多点
一次糟糕得多。

### 导入不再长出第二条 provider

`defaultProviderId` 每次都按「后端 + 模型名」造 id，于是同一个 Ollama 攒出
`local-ollama-qwen3-14b`、`local-ollama-qwen3-8b`、`local-ollama-gemma4-12b`……每条只挂一个
模型，删模型还得记着删对应那条。这就是面板上半截越拉越长的源头。

现在导入时先找这个端点是不是已经有一条**通用名**条目（`local-ollama` / `local-llamacpp`），
有就 `appendModelToProfile` 追进去，返回里带 `reused` 说清是复用。两条边界是有意的：

- **用户手填了 provider id 就不复用**（`parseImportInput` 新增 `explicitProvider`）—— 那是
  他主动指定的，不去猜。
- **自己起名的条目不当复用目标** —— `local-ollama-qwen3-14b` 这种分开配的往往调过 ctx /
  compat，塞新模型会让人意外。

端点比较用 `canonicalEndpoint`：补 `/v1`、`localhost`/`[::1]`/`0.0.0.0` 统一成 `127.0.0.1`、
去尾斜杠。不收敛回环名的话「复用」会失效 —— 用户填 `localhost:11434` 就照样长出第二条。

顺带修掉另一个潜伏 bug：`backendByName` 认不出来时返回的是**空串**而不是 `undefined`，所以
`BACKEND_BY_PORT[port] ?? backendByName(hint) ?? 'local'` 里那句 `?? 'local'` 兜不住空串，
生成的是 `local--qwen3-4b`（双连字符）。`PROVIDER_ID_RE` 恰好放行，所以一直没炸，只是 id
难看又难认。现在统一走 `genericProviderId()`，认不出后端时前缀就是 `local`。

### 测试

- `test/panel.mjs` 52 → **77 项**：新增 8 条差集断言（全一致 / 部分不在 / 全不在 / 后端多余
  不报警 / 省略 `:latest` / 文件式 gguf id / 未检测与连不上都不飘红 / 云端也照常算差集）、
  表头 `counts.stale` 汇总、11 条「复用同一后端」断言（含端口认不出时的双连字符回归）、
  5 条 `planAlign` 纯函数断言（摘死补新且活着的原样保留 / 无差值不写 / `:latest` 不误判 /
  全死拒绝 / 缺 ctx 退回兜底不写 0）。
- `test/panel-host.mjs` 新增第 8b 组 15 条：真跑 `apply()` 走 import 路由，验「复用
  `local-ollama` 而不是新建」「老模型没被改写」「displayName 没被覆盖」「重复导入标
  `alreadyThere`」「显式 provider 不被改写」；第 21 组 20 条验 align 的完整链路。
- 顺手修了 `test/panel-host.mjs` 的 `settingsStub.update`：原来 `{...row.value, ...patch}`
  平铺会把整个 `providers` 表换掉，和真实 `mergeLayers` 不符 —— 那样「对齐只动了一条
  provider」在测试里根本验不出来。现在照 `mergeLayers` 写：plain object 递归、数组整体替换。
- `npm run verify` → **1111 项 ✓ / 0 ✗**（0.5.0 基线 969）。

## [0.5.0] - 2026-11-14

这一版没有新功能，全部是「新用户能不能用起来」的适配性修补。起因是一个很朴素的问题：
别人从市场下载这个插件，面对不同的电脑和环境，能装上、能跑起来、能看懂出了什么事吗？
把三个环节各测了一遍，得到三处静默失败，逐个补掉。

### 机器上没装 git 就装不上（不是这个插件的问题，但会算在它头上）

市场装 `github:owner/repo` 这类源时，宿主在跑 pnpm 之前会先执行
`git -c credential.helper= ls-remote -- <repo> HEAD` 探连通性。**DSH 桌面端不自带 git**
（安装树里连一个 git 二进制都没有），所以全新机器上这一步直接失败。更糟的是两侧的报错
都指错方向：

- 命令行说的是「add the exact key under `allowBuilds`」—— 其实和 build 授权无关
- 市场说的是「找不到能用的 pnpm…退出码 9009」—— 其实是那句中文「不是内部或外部命令」
  命中了 `cmdNotFound` 的判定，把 git 缺失误诊成 pnpm 故障
- 宿主侧的分类器对三种真实输出（`spawn git ENOENT` / 中文「不是内部或外部命令」/
  `ERR_PNPM_GIT_RESOLVE_FAILED`）一律返回 `unknown`，而只有 `network` / `timeout` 才会
  中止安装 —— 于是安装继续往下跑，让 pnpm 再失败一次，用户看到的是两段互相矛盾的报错

这版改不了宿主的行为，能做的两件事都做了：

1. README 的「安装」开头加了一节「装之前先看这一条：机器上有没有 `git`」（0.5.2 之后这节
   挪到了「方式二：`github:` 源」底下，因为 npm 那条路不需要 git），写清楚怎么判断、
   各平台怎么装，以及**不想装 git 的绕法**——把源固定到 commit（`github:owner/repo#<sha>`）。
   这条实测能成：那种形式走 codeload tarball，pnpm 不需要 git；宿主那次 `git ls-remote`
   仍会失败但分类是 `unknown`、不中止安装。
2. 加 `publishConfig` 并为「发到 npm」补了发布就绪自检，发上去之后这条路彻底绕开 git。

### headless / sdk / acp profile 上面板不出现，而且一行日志都没有

控制面板挂在 `plugins.detail.section` 槽位上，这个槽位由
`@deepseek-ai/dsh-client-ui-plugin-manager` 声明，而它只被 `dsh-web-app` 依赖。
所以只有 `web` profile 有面板，`headless` / `sdk` / `sdk-minimal` / `acp` 都没有。

原来的问题是**完全静默**：`ctx.inject(['clientModules'], cb)` 在服务不存在时回调永不触发，
于是「自愈 + 写日志」整段不执行。用户装完插件，界面上什么都没有，日志里也查不到任何字，
只能认为插件坏了 —— 但裁剪其实完全正常。

改法分两层：

- `apply` 时立刻读 profile 自己的 `package.json` 里 `dsh.profile.bundles`，看有没有
  `dsh-web-app`。这是唯一不依赖服务注册时序的证据，进程活多久都算得出来。
  判定为没有宿主就当场写一行日志说明情况（原来要等 1.5 秒的定时器，而 headless profile
  常常在定时器触发前就因鉴权失败退出了 —— 实测踩到过）。
- 向上找带 `dsh.profile.bundles` 的 `package.json` 而不是写死相对路径：源码以 `link:`
  挂进 profile 时模块真实路径在源码目录里，层级和装到 `node_modules` 时不同，写死层数会
  指向不存在的文件而且静默失败。找不到就退回原来的服务探测。

自检那一行用 `·` 而不是 `✗` —— 「这个 profile 没有面板位」是 profile 的选择，不是故障，
用 ✗ 会让 headless 用户以为插件坏了。`status` 里也带上 `client: {state, tone, label, detail}`。

### 「未裁剪」原来只有一个模糊说法

`summarizeTrim` 在没裁到东西时只报「N 字符，未裁剪」，把五种完全不同的成因混在一起：
云端 provider 被放行（设计如此）、没拿到 provider 名、本地 provider 但段名一个没命中
（该去查配置了）、裁剪被关、这次没有 sections。前两种不用管，第三种要处理，但界面说的是同一句话。

现在 `trimAssembly` 每条早退路径都记下成因（`provider-not-local` / `no-provider` /
`nothing-matched` / `trim-disabled` / `no-sections`），`status.js` 按成因给不同文案。
面板上「该裁但没命中」用警告色并附一整行解释，其余保持中性。

### 新增测试

- `test/client-host.mjs`（12 项）——「有没有宿主都要说出来」。两种场景各跑一遍：没有
  `clientModules` 服务时必须明说面板不会出现、同时说明裁剪照常生效；有服务时要清 `pkgMeta`
  缓存、把本包标脏、报 ready。这条用例的价值在于它能在 CI 上跑 —— 原来这个静默点只能靠
  真机装一遍才发现。
- `test/publish.mjs`（31 项）—— 发布就绪自检：`publishConfig`、`files` 覆盖运行时真正加载的
  三样东西（`lib/`、`client.js`、`cordis.patch.yml`）、`dsh.bundle` / `dsh.client` 声明齐全、
  schemastery 保持 optional peer（写成硬依赖会让 profile 里多装一份副本，和宿主那份打架）。
- `test/panel.mjs` 加 11 条（累计 52 项）：五种成因文案 + `summarizeClientHost` 三态；
  `test/panel-host.mjs` 加 2 条（`status` 里带 `client` 字段，且 stub 下是「未知」不是「不可用」）。

`npm run verify`：909 → **969 项，0 失败**。

### 真机验证

全新 `DSH_HOME`，用真 CLI 装 tgz，再用真宿主 boot：

| profile | bundles 里有 dsh-web-app | 日志 |
| --- | --- | --- |
| `headless` | 否 | `· client 半边 没有宿主（面板不会出现，裁剪照常生效）`，当场判定，不等定时器 |
| `web` | 是 | `… 待探测` → 80ms 后 `client 半边有宿主 —— clientModules 服务可用` |

## [0.4.9] - 2026-11-06

面板在插件详情页里「突然消失了」：整块不渲染、页面上只剩空白，宿主一切正常，连崩溃日志
都没有。原因是 v0.4.8 引入的一个**作用域错误**：

```js
function AdoptBox(...) {          // 组件 A
  const portFor = (item) => ...   // 声明在这里
}
function Panel({ subject }) {     // 组件 B
  const scanModels = React.useCallback(async () => {
    ...
    setAdoptForm((prev) => ({ ...prev, port: portFor(first) }))   // ← 引用不到
  }, [])
}
```

语法合法，`node --check` 通过，**只有点过「扫描本机模型」之后才会在渲染期抛
`ReferenceError: portFor is not defined`**。而宿主给每个插槽条目包了一层错误边界：

```js
// @deepseek-ai/dsh-client-ui-renderer/lib/client.js:631
static getDerivedStateFromError(error) { ... return { failed: true } }
componentDidCatch(error) { console.error(...); this.props.onEntryError(error) }
if (this.state.failed) return <Anchor data-slot-error={this.props.slotKey} />
```

于是崩溃被**就地接管**：整块面板换成一个空的 `<div data-slot-error="plugins.detail.section">`，
宿主不崩、进程不退出、crash 日志不产生 —— 用户看到的就是「控制面板凭空消失了」。

改法：把 `isOllama` / `portFor` 这两个纯函数从 `AdoptBox` 内部提到 factory 作用域（两个组件
都要用），并在源码里写清为什么必须放在那里。

**新增 `test/client.mjs`（7 项）**，这是这个仓库第一次有 client 侧的测试。它自带一个最小
React 替身（`createElement` / `useState` / `useCallback` / `useEffect` / `useMemo` / `useRef` /
`class Component`），**真调函数组件、真在渲染期执行 `setState` 的 updater**、真递归渲染出 DOM
树、真去点「扫描本机模型」按钮，再用真机 `/status` 与 `/models` 的载荷回放。因为 `client.js`
是宿主进程外的模块（`window.__ModuleLoader__.load`），`node --check` 只能看语法，作用域和
渲染期异常只有这条回路能抓住。

写这条回路时踩到并修掉的三个坑（都写在测试注释里）：
- `useState` 的 setter 必须在**调用时**抓住当前组件（`const owner = current`），否则 `await`
  之后 `current` 已归零，更新写进别的袋子，首轮 3 个用例假失败；
- 组件 visit 去重按**函数对象**而不是函数名，否则同名组件被跳过；
- `flushEffects()` 除了 `await` effect 本身还要多转几圈微任务/宏任务 —— 组件里写的是
  `if (mine) load()`（不返回 promise），`await` 只等到「请求发出去了」。

`test:unit` 与 `check` 都接上了 `test/client.mjs`。顺带补上 `lib/status.js` 里早就该有的
`provider` 字段（面板的收益条一直在读 `trim.provider`，服务端从没发过，所以那半句永远是空的
—— 排障时看不出「这次装配被判成了哪个 provider」）。

`npm run verify`：909 个 ✓、0 个 ✗。

## [0.4.8] - 2026-11-05

点「拉起」一个 35B 的普通 `.gguf`，结果拉起的是 Ollama，注册出来的是
`local-ollama-nomic-embed-text-latest` —— 一个 embedding 模型。看着像「按钮接错了线」，
其实是三件事叠在一起，每一件都单独成立：

1. **端口被上一次点击粘住了。** v0.4.5 给「本机模型」列表加了「选中 Ollama 的模型时端口
   跟到 11434」（那个端口上跑的是 ollama，填 8090 会再起一份 llama-server）。但反过来
   没做：选中普通 `.gguf` 时端口不回到 8090。于是一次「先点 ollama、再点 gguf」之后，
   表单里那个 11434 就一直留着。
2. **服务端照单全收。** `adoptPanel` 只在「这个文件是 ollama 的 blob」时才走 ollama 那条
   路；普通 `.gguf` 落到 11434 上时它既不拦也不改口，直接去探那个端口。Ollama 在应答，
   于是整条流程借了它的端口，连 `ollama serve` 都不用起 —— 日志里那句「端口本来就在应答，
   跳过拉起」就是这么来的。
3. **对不上就抓第一个。** 想对上的名字是文件名去后缀（`local_model`），在 Ollama 的
   `/v1/models` 里当然对不上，而兜底是 `?? liveModels[0]`。embedding 模型常常排在第一位，
   于是它被当成了用户要的那个 35B。

三件事里第 3 件是真正把「端口错了」放大成「注册出一个完全不相关的 provider」的那一步 ——
只有它会让用户在一个列表里看到自己从没点过的模型。

改法：**端口跟着文件走，不跟着上一次点击走。**

1. **服务端按「引擎的端口」改口**（`lib/index.js` adoptPanel）。普通 `.gguf` 落在别的引擎
   的端口上（ollama 11434 / vLLM 8000 / LM Studio 1234）时改用 8090，并把这件事写进
   `portNote` 回给面板。只对**已知引擎的端口**改口：用户填个 9999 想喂自己的 llama-server，
   那是他的自由，照旧不抢。
2. **兜底不再瞎猜**（`lib/index.js`）。`pickModel` 对不上时，只有列表里**恰好一个**模型才
   取它（单模型后端报的 id 本来就可能和文件名不同）；多个模型对不上就**报错并列出它们**
   —— 「别猜一个用 —— 先确认这个文件喂给了正确的后端」。这比注册出一个错的 provider 好。
3. **前端端口不再粘**（`client.js`）。新增 `portFor(item)`：Ollama 的条目 → 它的端口，
   普通 `.gguf` → 8090。点名字选中和扫描后自动选中两处都改用它。
4. **把改口说给用户听**（`client.js`）。面板在「跳过拉起」那行之前多印一行 `· 端口 …是 …
   的，这个文件是普通 GGUF，改用 …（llama.cpp）`。

被排除的假设：不是 `launchPanel` 的端口解析错（它对 11434 的识别是对的，`planLaunch` 也
确实起了 `ollama serve`）；不是 provider id 生成规则错（`local-ollama-nomic-embed-text-latest`
正是「ollama 后端 + 模型名 slug」的正确形状，问题在喂进去的模型名）；也不是扫描把 35B 认成
了 ollama 的模型（它 `source: 'workbuddy'`，`grep -rn nomic dsh-local-trim` 零命中）。

测试：`test/panel-host.mjs` 新增第 17f 组 —— 普通 `.gguf` + 端口 11434，断言端口被改回
8090、注册成 llamacpp 后端、模型 id 不是 ollama 清单里的第一个、且把改端口说了出来。
先建红色回路（4 条断言全红，正是用户看到的现象）再动代码。



点「试跑」第一次必报 `This operation was aborted`，再按一次就成功。看着像假失败，
其实是**真的超时**，只是超时之后做了件更糟的事：把整段试跑共用的那个 `AbortController`
留在了 aborted 状态上，第二轮的「换个写法再试」于是立刻失败 —— 两轮请求挤在同一个
30 秒总预算里，第一轮把预算烧完，第二轮连发都发不出去。冷加载 17GB 权重时第一轮必定
烧完预算，于是「第一次必失败、第二次必成功」成了可复现的固定行为。

改法是把预算从「整段一次」拆成「每轮一次」，超时不再直接报错：

1. **每轮一个 `AbortController` + 一个 `setTimeout`**（`timers` 集合统一收尾清理）。
   第一轮 aborted 不再污染第二轮 —— 这是真正的根因，其它都是它的表现。
2. **超时自动再来一轮**（`retryOnTimeout`，默认开）。冷加载第一次超时几乎总是
   「权重还在读盘」，模型进程并没有死。点一次等于点两次，用户不必理解内存加载曲线。
   非超时错误（连不上、HTTP 报错）**不重试** —— 重试也是一样的结果，早点把原因给人看。
3. **超时文案单独说话**：`试跑超时（60 秒，已自动重试一次）—— 大模型第一次要把权重
   读进内存，比之后每次都慢；稍等片刻再点一次，或在配置面板把「试跑超时（秒）」调大`。
   原来的 `This operation was aborted` 是 undici 的 AbortError 原文，看不出该做什么。

- **新增**：`试跑超时（秒）`（`smokeTimeout`，默认 60，可设 5–600，超出夹回）。
  和 `拉起后等端口（秒）` 是两个不同的等待：**端口通了不等于能出字**，第一次请求常常
  还在把权重读进内存。慢机器 / 大模型调大它即可，不用再靠「点两次」绕。
- **变更**：`smokeTest` 默认超时 30 秒 → 60 秒；返回值新增 `timedOut` 与 `retries`
  字段（面板与日志不用再靠文案猜是不是超时）。
- **变更**：面板里「所以 `local_model.gguf` 这种也会显示成 `Qwen36_35B A3B`」这句举例
  去掉了 —— 别人的机器不一定下这个模型，拿它当例子只会让说明看起来像私人笔记。
  改说机制：文件名被改成别的也不要紧，名字读的是文件里的真名。
- **测试**：`test/panel.mjs` +4 组（第一次超时后自动重试一次；两次都超时时报超时文案
  且不冒充网络错误、不许出现 `This operation was aborted`；非超时错误不重试；
  `retryOnTimeout: false` 时只试一次且文案不带「已自动重试一次」）。41 项通过。

## [0.4.6] - 2026-11-04

扫描改看魔数之后，面板上出现了一行 `local_model.gguf | 15.8GB`。那就是 35B 的模型，
但**名字是错的**：WorkBuddy 把任何权重都存成 `local_model.gguf`，同一台机器上换个模型
还是这个名字，光看文件名分不出 A3B 还是别的，也看不出量化。真名一直躺在文件里 ——
GGUF 头部的 KV 区就写着 `general.name = "Qwen36_35B A3B REAP 0.25 …"`、`general.size_label = "A3B"`、
`general.file_type = 15`（Q4_K_M）、`qwen35moe.context_length = 262144`。v0.4.5 只把这条路
给 Ollama 走了（读 `metadata/*.json`），普通 `.gguf` 一个字节都没读。

探这道 KV 区踩了三个坑，都是同一种错：**把「读到的字节数」当成「必须读到的字节数」**。

1. **整块读头部**：先按 256KB / 1MB 把开头读进来再解析。GGUF 的 KV 区里躺着
   `tokenizer.ggml.tokens`（这个 35B 有 24.8 万条字符串）和 `tokenizer.chat_template`，
   它们把窗口占满，后面的 `general.file_type` 直接被截断 —— 窗口调多大都可能不够。
2. **按长度表跳字符串数组**：改成「读长度、按长度跳」之后算出 `2.7111490394611174e+22 B`
   这种天文数字。**那不是文件太大，是游标已经错了**：GGUF 的字符串数组是交错存储的
   （每条 `u64 长度 + 载荷`），不是「一张长度表 + 一块载荷」，按长度表连续读 8 字节会把
   载荷的首字节当成下一条的长度。
3. **把跳过的字节也算进预算**：跳只是移动文件指针，本身不花内存。把跳过的量计进预算，
   24MB 很快就被「跳过」烧完，于是又从半路放弃。

现在的做法是**读与跳分账**：键名和类型必读，超过 256KB 的字符串值和字符串数组只走位
（不复制 token 文本），非字符串数组超过 64 个元素也直接跳过，读的预算单独记。
游标越界（`pos + n > fileSize`）立刻停 —— 越界就是游标错了，继续读只会拿到垃圾。
半途超预算就返回已经拿到的键，不抛异常：多认出一个名字都是赚的。

- **新增**：`readGgufMeta(path, io)` —— 读 GGUF 头部 KV，返回原始键值对（可选注入
  `readMeta` 直通，或 `readRange` + `fileSize` 走内存假文件；默认走真实 fs）。
  预算：最多读 24MB、最多跳 2GB、最多 4096 个键。
- **新增**：`decorateWithGgufMeta(entry, meta)` —— 折进扫描条目：`modelName`
  （`general.name` 整串）、`readableName`（`general.basename` + `general.size_label`，
  即 `Qwen36_35B A3B`，比整串好认）、`architecture`、`sizeLabel`、`contextLength`、
  `quantization`（表里没有的编号不显示，比如 mmproj 的 32）。
- **新增**：扫描时按体积降序给前 40 个文件补元数据（`metaReads` 回报读了几次，
  `ggufMeta: false` 可关）。**Ollama 的条目已有 metadata 就跳过**，不为了同样的信息
  再开一遍 5GB 文件；即使读了也不让元数据顶掉 tag —— tag 是要发给 11434 的模型 id。
- **变更**：面板显示名优先级改为 `tags[0] → readableName → modelName → 文件名`，
  `general.name` 整串挪进悬停详情（它常常是 `…_REAP_0.25_V2_Agentic_…_Iter191_Fixed`
  这种内部编号，一行塞不下）。`models` 路由多回 `metaReads`。
- **修复**：投影文件（`local_model.mmproj.gguf`）现在也按 `general.type === 'mmproj'`
  认，不再只靠文件名里的 `.mmproj.` —— 名字被改掉时才算得准。
- **修复**：`readRange` 短读（文件被截断）不再把半截字节当值用，读到多少算多少。
- **测试**：`test/launcher.mjs` +6（真造 GGUF 字节流：真名/量化/上下文、长 chat_template
  之后的值照样读得到、字符串数组首条跨块时不把载荷当长度、非 GGUF / v1 / n_kv 离谱 → 空对象、
  紧凑名与 mmproj 判定、扫描接线可关可限次）；`test/panel-host.mjs` +1 组（面板透传
  `readableName`/`fullName`/`metaReads`）。真机验收：35B 报 `Qwen36_35B A3B` +
  Q4_K_M + `A3B` + ctx 262144，读 44 个键 / 16ms，整趟扫描 31ms。

## [0.4.5] - 2026-11-04

装了 Ollama 的机器上，「扫描本机模型」只列得出一个模型。不是扫描范围没覆盖到 ——
`~/AI/models` 本来就在 `modelRoots()` 里，Ollama 的权重就在它下面的 `ollama/blobs/` 里 ——
是**文件名根本不含后缀**：`sha256-a3de86cd1c13…`。而老代码判权重只认 `/\.gguf$/i`，
于是那 5.2GB 和 9.3GB 的模型在清单里彻底不存在，面板上还表现为「这台机器只有一个模型」。
更麻烦的是就算把它列出来也点不动：`adoptPanel` 硬挡 `只能选 .gguf 文件`。

### 新增

- **认权重加第二条判据：文件头魔数**。`readGgufMagic(path)` 读前 4 个字节，等于 `GGUF` 就算。
  不是「所有文件都开一下」—— 只有**没有点号的、且体积 ≥8MB** 的名字才去开（`minGgufBytes`，
  可用 io 覆盖），并且整趟扫描最多读 600 次（`maxMagic`）；明确不是权重的后缀
  （`.bin/.json/.md/.safetensors/…`）直接跳过，一次文件都不开。为什么不干脆全部读魔数：
  blobs 目录里那 7 个 manifest/vconfig 也是无后缀的 `sha256-*`，全读等于白烧 IO，
  而且靠大小猜「这个 120 字节的 sha256 是模型」会造出一堆打不开的假条目。
- **单独一趟 Ollama 清单解析**（`ollamaModelRoots` + `scanOllamaModels`）。不去 blobs 里猜，
  而是读 `manifests/` 与 `manifests-v2/`，只取 `mediaType === application/vnd.ollama.image.model`
  的层（明确排除 adapter/mmproj/projector 层），拿它的 digest 指回 `blobs/sha256-<digest>`。
  这样三件事同时解决了：**名字**（路径 `<host>/<ns>/<name>/<tag>` 还原成 `qwen3:14b`，
  `latest` 不加冒号）、**一个 blob 多 tag**（合并成一条，`tags` 列全）、**体积**
  （manifest 声明的 size 兜底，stat 拿不到也不至于 0）。根目录顺序：`OLLAMA_MODELS`
  环境变量排最前（很多人把 ollama 库指到大盘），然后 Windows
  `~/AI/models/ollama`・`%LOCALAPPDATA%\ollama\models`・`~/.ollama/models`，macOS
  `~/.ollama/models`・`/usr/share/ollama/.ollama/models`，Linux 再加
  `/usr/lib/ollama/models`・`/opt/ollama/models`。**判定「是不是 ollama 库」看有没有
  `manifests`/`manifests-v2`/`blobs`** —— 一个恰好叫 ollama 的普通目录不会被误认。
- **按 inode 去重**。同一份权重被硬链接到多处（ollama 与 workbuddy 共用盘时很常见）只列一次，
  赢家按「有没有名字」定：有 tag 的胜过 `sha256-…` 的；同名同 inode 时 ollama 的元数据会
  **合并进已有条目**（`mergeDuplicate`：补 tags、把 `sha256-*` 的名字换成可读名、补体积），
  而不是丢掉 ollama 那份信息。拿不到 `dev/ino`（假 fs、老内核）就退化成不去重，绝不瞎合并。
- **读 `<root>/metadata/sha256-<digest>.json` 的 kv**，带出 `general.name`、
  `general.architecture`、`<arch>.context_length`、量化标签。前端一行现在长这样：
  `qwen3:14b  [Ollama]  Q4_K_M  8.64G`。
- `models` 路由的每条结果新增 `source / origin / tags / readableName / engine / port /
  quantization / architecture / modelName / contextLength`（后五个没读到就不带，不给前端
  造一堆空字段）。

### 变更

- **`adoptPanel` 不再要求 `.gguf` 后缀**，改成三条判据：扩展名 → Ollama 清单里的名字 →
  文件头魔数，任一命中就放行；都不中才拒，且错误文案把三条都列出来（老文案只提 `.gguf`，
  用户看着自己硬盘上明明白白的模型却说「不是 gguf」，等于把 bug 报给用户）。
- **选中 Ollama 的模型时走 ollama，不再另起一份 llama-server**。这是这一版真正的取舍：
  blob 本身是合法 GGUF，硬喂 llama.cpp 也能起 —— 但那意味着同一个模型在显存里存在两份，
  还绕过 ollama 的加载与调度。所以插件只做「确认 11434 有 ollama 在应答（没有就按已知
  后端起 `ollama serve`）→ 用 **tag** 当模型 id → 注册成 `local-ollama-<slug>` → 试跑」。
  **用户显式填了别的端口就不抢**：那是要拿这份文件再起一个服务，照旧传路径走 llama.cpp。
  前端选行时端口自动跟到 `item.port`，别名提示也从「别名取文件名」变成分叉的
  「模型名取 tag：qwen3:14b（走 Ollama 的 11434，不再起一份 llama-server）」。

### 修复

- **`FILE_TYPE_LABELS` 量化表整体错位**：照搬了旧的 llama FILE_TYPE 序号，15 标成 `Q5_K_S`。
  真机 `ollama show qwen3:8b` 报 **Q4_K_M**，metadata 里 `general.file_type` 是 **15** ——
  那个数字就是 **ggml_type 枚举的原值**。按真实序号整表重写（`4/5` 是已移除的 Q4_2/Q4_3、
  `19` 空号，都不给标签；不认识的编号也不显示，宁可少说一个标签，别说错）。
- **Windows 上目录判定不可信**：原来用 `exists(dir + '/')` 区分文件与目录，实测
  `existsSync('<一个文件>/')` 在 Windows 返回 **true** —— 结果每个 manifest 都被当成目录递归，
  `scanOllamaModels` 一个模型都读不出来（`len 0`，还不报错）。改成**按内容分岔**：
  先 `readManifest` 试读（体积 >2MB 直接跳过），JSON 里有非空 `layers` 数组就是 manifest，
  否则才递归。顺带也不再依赖任何平台的尾斜杠语义。
- **假 fs 不再被拉去扫真实 Ollama 目录**：单测里 `exists: () => true` 会让三个标准位置全部
  「存在」，然后沿假树钻到 maxEntries 上限，**谎报 `truncated: true`**（打挂「没超限时不
  谎报截断」那条断言）。现在要求显式 `ollamaRoots` 或 `ollama: true` 才跑这一趟 ——
  传了自定义 fs 又没给 roots，就不去碰真实盘。

### 测试

- `test/launcher.mjs` 45 → **57 项**：tag 还原并指回 blob、量化 `Q4_K_M`、`latest` 不加冒号、
  同 blob 多 tag 合并、blob 不在盘上就不列、只有 adapter 层不算主模型、`exists:()=>true`
  （模拟 Windows 尾斜杠）仍能读到、主扫描与 ollama 合并后不重复、不给 roots 时不碰真实目录、
  魔数只收无后缀大文件且 `notes.md` 一次文件都不开、`ollamaModelFor` 正反斜杠都命中 /
  miss 与空串回 undefined / 给了 `io.models` 就不再扫盘、`ollamaModelRoots` 候选全是有效
  字符串 + 普通同名目录不算库 + `OLLAMA_MODELS` 排最前且原样用。
- `test/panel-host.mjs` 新增 **17b/17c/17d** 三组（adopt 一个真 blob → 端口跟到 11434、
  `already` 复用、`model` 是 tag、provider 是 ollama 后端；三种判据都不中才挡并带回路径；
  `models` 清单带出 tag/量化/引擎/端口/source），并在 `tmpdir` 里**现造一份真的 Ollama 存储**
  再把 `OLLAMA_MODELS` 指过去 —— 之前这类用例的结果取决于跑测试的机器装没装 ollama，
  现在跨机器一致。假 fetch 也按端口分叉（8090 报 `qwen3-4b`、11434 报 `qwen3:4b`），
  否则 `pickModel` 会靠「取第一个」兜底命中，测不到 tag 精确匹配这条真实路径。
- 真机验收（这台机器）：`scanLocalModels({depth:2, dirs:localModelDirs()})` 从 1 条变
  **4 条 / 4ms / truncated=false** —— `local_model.gguf 15.79G(workbuddy)`、
  `qwen3:14b 8.64G Q4_K_M(ollama)`、`qwen3:8b 4.87G Q4_K_M(ollama)`、
  `local_model.mmproj.gguf 0.84G(视觉投影)`；`ollamaModelRoots()` 命中
  `C:/Users/Lyonl/AI/models/ollama`（`OLLAMA_MODELS` 那条路）。


删除键改了对象。0.4.3 把它做成了「删磁盘上的 gguf」，这是理解错了 —— 需要的从来不是删
15.8GB 的权重文件，而是清掉 `llm-pi-ai` 里那几条僵尸 provider：指向一个从没起来过的端口、
同一个端口注册了两遍、或者模型文件早就没了还留着的那几条。删 gguf 是危险且不可撤销的，
删配置随时可以重新导入 —— 两个操作的风险差了一个量级，放在同一个按钮上是设计错误。

### 变更

- **删除键搬到 provider 表上**，`deleteLocalModel` 整个删掉（`lib/launcher.js` 里不再有
  `unlink` 的调用，`fsUnlinkSync` 的 import 也去掉了）。本机模型列表回到纯展示 + 选中，
  不再有删除入口 —— 权重文件是磁盘上的既有文件，插件不动它。
- **新增 `unregisterProvider({ settings, provider, ns })`**（`lib/provision.js`）。三条硬约束：
  1. 只能用 `settings.mutate(ns, [{ op: 'unset', path: ['providers', id] }], revision)`。
     `update` 走 `mergeLayers`，往 `providers[id]` 写 `null` 只会留下一个 null 的 provider 键，
     `llm-pi-ai` 的 loader 见到会当成配置错误而不是「没有这一条」。只有 `mutate` 的 `unset`
     内部是 `Reflect.deleteProperty`。
  2. **删完必须回读**。`unset` 对「来自下层（profile 的 `cordis.patch.yml` 或 home patch）的
     键」不是删除而是**恢复** —— 把下层的值原样 set 回来。表现出来就是「调用成功了但配置还在」。
     所以回读一次，键还在就回 `{ removed: false, inherited: true }` 并把原因指到那个文件，
     绝不谎报成功。
  3. 老版本 DSH 的 `settings` 没有 `mutate()` 时明说做不到，而不是假装删掉了。
- `deletePanel` 重写：入参从 `{ path }` 变成 `{ provider }`，删前先记下这条长什么样
  （`summarizeProvider`），删成功才清 `onlineCache` / `baseUrlCache` 并 `planAll()`
  （provider 表变了，工具面得重算），返回里带 `already` 标记与「磁盘上的 gguf 没动」。
- 面板：删除按钮挪到 provider 行，点两次确认（第一次变「确认删除？」），删中显示
  「删除中…」，点别的行撤回。`title` 上写明白「不删磁盘上的 gguf」，免得有人以为点了会丢模型。
- 测试：`test/launcher.mjs` 45 项（删掉三段 `deleteLocalModel` 用例）、`test/provision.mjs`
  新增 6b 段 8 条、`test/panel-host.mjs` 第 20 组重写成 13 条（含「没走 update 写 null」
  「`unset` 的 path 恰好是 `[providers, <id>]`」「别的 provider 一个没动」）。合计 **763 条断言**。

### 为什么记这一版

因为我先把「删除」的对象搞错了，而且错得很自然 —— 面板上列着 gguf，删除键就顺手接到了 gguf
上。真正该问的是「用户看着这一行，想让它消失的是什么」：是那条把 8090 指向一个不存在的
服务的配置，不是那个 15.8GB 的文件。顺带发现 `settings` 的两个隐式约定（删键只能 mutate、
继承来的键删不掉会静默恢复），这两条不写下来，下次还会用 `update` 写 `null` 然后困惑为什么
provider 表里多了一条 `null`。

## [0.4.3] - 2026-11-04

本机模型列表加删除键。上一版能扫出一堆 gguf、能一键配置，但删不掉 —— 想清磁盘只能
自己去资源管理器里找，而模型动辄 15–20GB，找错文件区的代价不小。

### 新增

- **`deleteLocalModel(io)`**（`lib/launcher.js`）和对应的第 13 条 bridge 路由
  `POST /api/dsh-local-trim/delete`。四个硬约束：
  1. 只认 `.gguf`（含 `.mmproj.gguf`）—— 目录本身永远不会被递归删除（`unlink` 而不是 `rm -rf`）；
  2. 必须落在扫描目录里（`modelDirsForPanel()` 的同一份清单）—— `../`、系统路径、
     以及前缀相像的兄弟目录（`/models-other` 之于 `/models`）一律拒；
  3. 文件已经不在了就如实回「已经不在了」，不谎报成功；
  4. `unlink` 抛错（`EBUSY` / `EPERM` / 只读盘）时把系统错误原样带回，不吞成一句「失败」。
- **面板把下拉换成列表**：每个 gguf 一行（体积、`偏大`、`视觉投影` 都标出来），点名字选中，
  右侧删除。删除要点两次 —— 第一次只把按钮变成「确认删除？」，因为删文件不进回收站、没有撤销。
  视觉投影 `mmproj` 也列出来（否则删不掉），但点它不会选中、也不能当主模型起服务。
- **删前告诉你谁在用**：`providersUsingModel()` 拿模型文件名去掉 `.gguf` 后的主干去比
  provider 里的 `models[].id`，命中就在结果里回「还有 N 个 provider 指着它（配置没动）」。
  这只是**提示**：别名和文件名一致是常见约定而非规范，所以既不用它阻止删除，也不自动改配置。
- 删成功后清在线缓存并**重扫一遍**，让列表反映磁盘真实状态，而不是本地先抹掉一行。
- **体积按量级换单位**：`formatBytes()` 挪进 `lib/status.js` 并导出（GB / MB / KB）。
  一开始所有体积都除以 1GiB，于是删掉一个 300MB 的小模型会说「已删除（0.3GB）」，
  删掉 2MB 的探针文件说「0.0GB」—— 数字没错但读起来像坏了。拿不到体积时回 `?`，
  不假装成零字节。
- **「删除中…」此前根本显示不出来**：`onDelete()` 在点击时先清了 `pendingDelete`，
  三元判断于是永远落到「删除」。改成按「这一行是否正在被删」判断（从 `busy` 里读路径）。
- 点别的行会撤回那次「确认删除？」，避免手快连点两个模型时删错。

### 为什么记这一版

这是插件里第一个真的会动用户磁盘、且**不可撤销**的操作。所以判据写得很窄：删什么（只 gguf）、
删哪（只扫描目录内）、失败说什么（原话），三条都在 `deleteLocalModel` 里而不是散在面板上 ——
面板能绕过，函数不能。成功路径的测试只用假 `unlink`（`test/launcher.mjs`），CI 上不会真的删文件；
宿主侧用例（`test/panel-host.mjs` 第 20 组）只验拒绝的那几条分支，外加一条「扫描目录内但不存在」
的路径 —— 它证明范围校验放行、存在性校验拦住，两个条件同时成立。

### 测试

- `test/launcher.mjs` 45 → **48** 项（`deleteLocalModel` 三条：正常删 + 路径归一化、四类拒绝、`unlink` 抛错）。
- `test/panel-host.mjs` 新增第 20 组 8 条断言；路由表从 12 条改成 13 条（此前漏了 `stop`，一并补上）。
- `test/panel.mjs` 36 → **37** 项（`formatBytes` 五档 + 三个「不知道」的兜底）。
- `npm run verify` 全绿，**749** 条断言。

## [0.4.2] - 2026-11-04

这一版把「只在本机跑得通」的地基换掉。v0.4.1 及以前的代码里到处是
`C:/Users/<USER>/...`、`llama-server.exe`、`nvidia-smi` 这种本机专属假设 ——
在别人的 Linux / macOS 机器上会表现为「扫不到模型 / 找不到二进制 / 一拉起就报参数错」。
不是因为逻辑错，而是因为规则根本不该写死。

### 修复

- **路径全靠 `process.env.USERPROFILE ?? 'C:/Users/' + USERNAME` 拼**。
  Linux/macOS 上这两个变量都不存在，会拼出 `C:/Users/.workbuddy/local-models`
  这种谁都不认识的路。新增 `homeDir()`（优先 `os.homedir()`）、`dataDir()`
  （Windows `LOCALAPPDATA` / macOS `~/Library/Application Support` / 其它 `XDG_DATA_HOME`）、
  `joinPath()`、`toSlash()`、`exeName()`，全部按 `process.platform` 推导。

- **`joinPath` 第一版把绝对路径的开头斜杠吃掉了**：`joinPath('/home/u','models')`
  得到 `home/u/models`，从绝对路径变成相对路径，落到 cwd 下。改成保留首段前导斜杠。

- **`KNOWN_LAUNCHERS` 的候选全是 Windows 路径**（`C:/Users/<U>/AI/ollama/ollama.exe`、
  `%LOCALAPPDATA%/LM-Studio/lms.exe`…），换机器只能靠 PATH 上的裸名字兜底。现在按平台给出
  官方安装位置，并且四个后端各认一个覆盖环境变量：`OLLAMA_BIN` / `LLAMA_SERVER_BIN` /
  `VLLM_BIN` / `LMSTUDIO_BIN`（指定后直接排最前）。

- **模型目录把 WorkBuddy 的布局当唯一来源**。新增 `modelRoots()`：`DSH_LOCAL_MODELS_DIR`
  优先，然后 `~/models`、`~/llama.cpp/models`、`~/.cache/llama.cpp`、`~/.lmstudio/models`、
  `<dataDir>/LM-Studio/models`，`~/.workbuddy/local-models` 降级成候选之一。
  `localModelDirs()` 全部改走它；新增配置项 `modelDirs`（数组，支持 `~`）让人补自己的目录。

- **`llamaCppAutoArgs` 只在 WorkBuddy 的 `files/` 下找 gguf**，别的机器上就算装了
  llama.cpp 也报「没有模型」。改成按 `modelRoots()` 顺序找第一个含 `.gguf`（排除 `.mmproj.`）的目录。

- **`planLaunch` 只认 `input.existsSync` 这一个注入名**，调用方传 `exists` 会被静默忽略
  （测试里就踩了：明明注入了假文件系统，还是报「没找到 llama-server」）。现在两个名都认，
  `scanLocalModels` 同理。

- **`detectGpuBytes` 只认 NVIDIA**。换 AMD 卡或 Apple Silicon 就永远拿 0，预检退化成
  「模型全额压内存」→ 好机器也被判 `warn`/`risky`。新增 `detectGpuInfo()`：
  NVIDIA `nvidia-smi` → AMD `rocm-smi --showmeminfo vram`（认字节数和 `GiB` 两种写法，
  带单位的那条必须先匹配，否则 `24.0 GiB` 会被纯数字规则读成 24 字节）→
  Apple Silicon `sysctl -n hw.memsize` 取四分之一并标 `unified: true` → 都没有返回 0。

- **参数能力按「本机实测」写死**。`--load-mode` / `--fit` 是新版 llama.cpp 才有的，
  老版本没有；反过来 `--no-mmap` 在新版本里已经非法。现在拼命令行前先跑
  `llama-server --help`，把出现的 `--flag` 全抠出来（`parseHelpFlags` / `probeHelpCaps`，
  按路径缓存），只拼它真认的那些；**探不出来就不裁剪**（宁可让引擎自己报错，也别因为
  探测失败丢掉好参数）。被裁掉的参数会出现在 `planLaunch` 返回的 `dropped` 里。

- **预检预留内存写死 2048 MiB**。改成配置项 `reserveMb`（0 = 不预留，Linux 服务器可调小）。

- **LM Studio 被归进「必须带模型参数」那一档**。它其实自带 `lms server start --port N`，
  模型是运行时按请求加载的，不需要启动参数。原来点拉起会直接回「需要模型文件才能起，
  插件不替你猜」—— 对 LM Studio 是纯误报。`KNOWN_LAUNCHERS` 的 `args` 因此允许写成
  `(port) => string[]`，交给 `resolveCommand` 之后求值（端口要传进去）。

- **失败提示里的示例命令一套逻辑套所有后端**。原来回给用户的是
  `-m 模型.gguf --host ... --port ...`，那是 llama.cpp 的写法；vLLM 认的是
  `--model <目录或仓库 id>` 且不做 gguf，照抄必报错。改成每个后端带自己的
  `exampleArgs` 与 `modelNoun`：vLLM 说「模型（目录或仓库 id）」，llama.cpp 说「模型文件」。

- **`joinPath(process.env.LOCALAPPDATA, ...)` 在非 Windows 上会拼出 `undefined/...`**。
  Ollama 与 LM Studio 的 Windows 候选都这么写过；虽然分支只在 WIN 下走，
  但变量缺失（精简镜像、被清空的环境）时依然会拼出相对路径。统一改走 `dataDir()`。

- **`--n-gpu-layers auto` 与 KV 量化被硬塞给老引擎**。`auto` 这个取值和 `--fit`
  是同一代加进来的；没有 `--fit` 的 llama.cpp 只认 `--n-gpu-layers` 的数字，
  KV 量化的类型表也窄（`q8_0` 未必在 allowed values 里）。能力探测只按 flag 名过滤，
  拦不住「flag 在、取值不在」。现在按 `--fit` 的有无分两套组合：老引擎给 `99` 层、
  不下发 `--cache-type-k/v`；新引擎保持 `auto` + `q8_0`。`llamaCppAutoArgs` 的返回值
  多了 `modernEngine`，日志里能看出走的是哪一套。

- **`parseHelpFlags` 只认长参数**。`-c` 是 `--ctx-size` 的短写，只抠 `--flag` 的话
  `-c 65536` 会被判成「引擎不支持上下文长度」整条裁掉 —— 真机 b11012 上就这么丢过，
  上下文悄悄退回引擎默认值。现在短参数（`-c` / `-m` / `-t`）也收，正则带捕获组
  （不带括号时 `match[1]` 是 undefined，直接崩）。

- **统一内存（Apple Silicon / 核显）被重复扣除显存**。`hostBytes = sizeBytes − gpuBytes`
  对独显成立，对统一内存就错：显存和内存是同一个池子，减一遍等于凭空多出余量。
  24GB 的 Mac 装 16GB 模型会被算成「只占 10GB」→ 判得比实际宽松。新增 `unified` 入参，
  为真时按 `sizeBytes` 全额比内存，上限也只算 `totalMemBytes` 一次。

- **`splitCommand` 不认 POSIX 的单引号与转义**。`'/opt/my tools/llama-server' -m x`
  这类命令在 Linux/macOS 上会被切碎成三段。现在非 Windows 平台认单引号与 `\\` 转义；
  Windows 保持原样（反斜杠是路径分隔符，不能当转义符）。

- **`reserveBytes: 0` 被当成「没填」**。配置项 `reserveMb: 0` 本意是不预留，
  但判据写的是 `> 0`，会被悄悄改回 2048 MiB。改成 `>= 0` 才算显式。

### 新增

- `test/portable.mjs`（35 项）：路径拼装、`modelRoots` / `DSH_LOCAL_MODELS_DIR`、
  候选表不含 `undefined`、`detectGpuInfo` 的三个厂商分支、`--help` 能力探测与裁剪、
  `reserveBytes` 可配、统一内存不重复扣显存、`LM Studio` 与 `ollama` 各自的固定参数。
  全部用假 platform / 假 exec，不依赖跑测试的机器是哪台。
- `test/platform-sim.mjs`：`Object.defineProperty(process, "platform", …)` 在 import 之前
  覆盖平台，让 `launcher.js` 顶部的 `const WIN/MAC` 按目标平台求值，然后逐个断言候选表
  ——别的平台不许吐出 `C:/` 或反斜杠、候选不能重复、最后一项必须是交给 PATH 的裸名。
  三个平台各跑一遍（`npm run test:portable`）。这是「不在 Windows 上也能验证非 Windows 分支」
  的唯一办法：`os.homedir()` 骗不到，所以家目录只断言格式不断言前缀。
- CI 增加 `Cross-platform paths, GPU detection, --help capability probing` 与
  `Platform simulation (linux / darwin / win32 candidate tables)` 两步；
- `test/fake-platform.mjs` + `test/run-sim.mjs`：用 `--import` 预加载改掉
  `process.platform`，把**整套测试**（不只候选表）按 linux / darwin 再跑一遍。
  `os.homedir()` 也是可以骗的，但必须改对变量：真实的 Windows 上它只认
  `USERPROFILE`（删掉反而退回真实家目录，`HOME` 完全不看），Linux/macOS 认 `HOME`。
  一开始只改 `HOME`，模拟 darwin 时家目录仍是 `C:/Users/<你>`，候选表里混进一堆
  `C:/...` —— 而这正是要抓的东西，等于这套测试白跑。现在两个都指到 `/sim/nobody`。
  这一层是被真机 CI 逼出来的：`test/portable.mjs` 里断言写 `endsWith("lms.exe")`，
  在 macOS runner 上 `exeName()` 不加后缀，直接红 —— 而本机是 Windows，永远发现不了。
  入口用 `node test/run-sim.mjs`，不是 `DSH_SIM_PLATFORM=… node …`：后者的前缀语法
  只在 POSIX shell 成立，Windows 的 npm script 会报「不是内部或外部命令」。
- `test/stranger.mjs`：把本机的所有有利条件全抹掉再跑一遍 —— 没有
  `nvidia-smi`/`rocm-smi`/`sysctl`、家目录里没有模型、`PATH` 是空的、三个平台各来一次。
  判据是「优雅退化」而不是「能跑」：显存探测失败要退化成 0 而不是 NaN，`--help` 探不到要
  返回 null（不裁剪任何参数）而不是全部丢掉，一个 gguf 都没有时要回 `no-model` 并列出
  找过的目录，`planLaunch` 失败要说清搜过哪些路径。别人的机器上第一眼看到的就是这些分支，
  而本机因为什么都有，永远走不到。
  另起一个 `cross-platform` job 在 **真的** `windows-latest` 与 `macos-latest` 上跑
  （Node 22，不参与 3×3 矩阵）：平台推演再像，也不等于真机 —— `homeDir()`、PATH 分隔符、
  可执行文件后缀这些只有真跑才知道。
- README 新增「跨平台」整节：支持矩阵、两个模型目录入口、四个二进制变量、
  `--help` 探测语义、三条显存探测路径、`reserveMb`。
- `.gitattributes`（`* text=auto eol=lf`）：此前仓库里 CRLF / LF 混合，每次 commit 都是整文件 diff。

### 为什么记这一版

「在本机能跑」和「在哪都能跑」之间隔着一整层平台假设。这一版之前，插件对下面这些东西
全都是默认的：家目录在哪、数据目录在哪、后端装在哪、模型放在哪、显存怎么问、参数支持哪些。
任何一个假设不成立，表现都是同一句话：「找不到 / 起不来」，而用户看不出是哪一环。
现在每一环都有明确的推导规则和覆盖开关，报错也能指到具体哪一环。

## [0.4.1] - 2026-11-04

v0.4.0 的资源预检建立在一个错误前提上，这一版把它连根改掉。

### 修复

- **`--no-mmap` 是非法参数，插件一点「一键配置」就必然起不来**（P0）。
  实测 b11012：`llama-server.exe --no-mmap` → `error: invalid argument: --no-mmap`。
  正确写法是 `--load-mode auto|none|mmap|mlock|mmap+mlock`（四个值用 `--version` 逐一验证均可解析）。
  新增 `LOAD_MODES` / `normalizeLoadMode()`，`--no-mmap` 只作为旧入口被转成 `--load-mode none`，
  再也不出现在拼出来的参数里。

- **`checkModelFit` 拿 gguf 全长比内存，把能跑的机器判成 `risky`**。
  实测这台机器：16.9GB gguf 正在跑 27.2B MoE，进程 WorkingSet 只有 285–691MB、
  Private 19GB 全是 file-backed 可回收页，系统 Available 还有 2.2GB，不爆不换页 ——
  因为热权重在显存里（VRAM 14289/14848MiB，util 87–93%，SM 时钟 2444/3003MHz）。
  新的口径是**显存装不下的那部分**：`hostBytes = sizeBytes − gpuBytes`，
  比 `max(totalmem − 2GB, freemem)`。硬拦只剩「显存 + 内存都装不下」；
  mmap 模式下装不下判 `warn`（照跑，只是开头慢）；`none` / `mlock` 判 `risky`（真吃 RAM）。

- **`detectGpuBytes()`**：`nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits`，
  失败返回 0 让预检退化成「不算显存」而不是报错。宿主侧 60 秒缓存（面板每条模型都要问）。
  注意 `--query-compute-apps=used_memory` 在这台机器全报 `[N/A]`，只能问总量。

- **`adopt` 的 `sizeBytes` / `gpuBytes` / `totalMemBytes` 可从入参覆盖**。
  本来只给测试用，现在也是诊断手段：CI 的 runner 没有 nvidia-smi、内存只有 15.6GB，
  不覆盖的话「能跑的机器不该被判 risky」这条断言在 CI 上永远测不到。
  传入非正数或省略就回落真实探测，生产路径行为不变。

- **面板不再谎称「会改用 --no-mmap」**。`AdoptBox` 多一个「加载方式」下拉
  （空=引擎自己决定 / mmap / none / mlock / mmap+mlock），默认留空走 llama.cpp 的 auto ——
  默认关 mmap 才是真吃满内存。确认勾选框文案改「我知道会很慢」。

### 为什么要记这一版

v0.4.0 的 `risky` 判据和 `--no-mmap` 是同一个误解的两面：把「MoE 冷启动慢」当成
「权重太大装不下」。实测吞吐说明白了 —— 前 1000–2000 token 是预热（20 → 28 → 36 tok/s），
之后恒定 76 tok/s（prose 75.5 / 计数 76.2 / 代码 71.9），prefill 3215 token 674 tok/s，
预热完 IO Read 归零。判断依据是显存装不装得下，不是文件大小。

### 测试

- `test/launcher.mjs` 41 → 45 项：`--load-mode` 白名单与透传、`normalizeLoadMode` 六个边界、
  `noMmap` 兼容入口、`checkModelFit` 五档全部重写（含「这台机器真实数字 → ok」那条回归）。
- `test/panel-host.mjs` 19 → 20 组：第 16 组从「15.8GB 必然 risky」改成
  「15.8GB + 14.5GB 显存不再被误判」+ 新增 16b「塞 40GB 体积才拦，且不改 load-mode」。

## [0.4.0] - 2026-11-04

一次全量复盘之后的集中修复。触发点是一次真实的静态审计：13 项问题里有 3 个是**静默失效**
（不报错、日志照写、只是没干活），这类最值得先修。

### 修复

- **`trimAssembly` 的早退条件只比段数，不比内容**（严重）。
  原来判 `keptSections.length === sections.length && keptContexts.length === contexts.length`
  就 `return assembly` —— 段数没变时直接返回原对象，于是 `spliceInject` 换进去的一页纸注入
  和 `slimToolSchemas` 的瘦身结果**一起被丢掉**，日志里还写着「已裁剪」。
  现在同时比内容（逐项 `===`）和 tools 引用；只要任一不同就继续走完。
  复现：`dropSections: []` 时 `inject len: 4000`（原文没被替换）、`tool desc len 400`（期望 140）。

- **注入正文在 `apply` 时只算一次**（严重）。
  `const lightBody = resolveInject()` 写死在装载那一刻，之后改 `~/.dsh/local-llm/light-inject.md`
  必须重载插件；而面板改 `injectText` 却能实时生效 —— 同一个配置项两条路径两种行为。
  现在 `currentInject()` 每次调用都 `statSync` 一次（`mtime + size` 做 stamp，命中才复用），
  三处调用点全部改成现读。开销是一次 stat，换来「改完即生效」这条 README 第 387 行的承诺。

- **`runDetached` 的 env 在 Windows 上会拼出大小写双键**（地雷）。
  `{ ...process.env, ...(input.env ?? {}) }` 在 PowerShell 下展开出的键名是 `Path`，
  调用方再塞一个 `PATH` 就是两个键。Node 在 Windows 上按字面匹配，子进程实测直接
  `spawn -> null err: ENOENT` —— 连 `node` 都找不到。
  新增 `mergeEnv(base, extra)`：按大写归一化去重、后写覆盖先写、保留后写的键名、
  `undefined` 不覆盖。`whichOnPath` 也改走新增的 `envPathValue()`（`PATH` / `Path` / 任意
  `/^path$/i` 都认）。

### 新增

- **`stop` 路由（第 12 条）**。之前只能起不能停 —— 17GB 模型把机器拖死那次，面板毫无办法。
  只肯停**本插件自己 spawn 过**的 pid（内存表 `launched`），别人的 `ollama serve` 一概不动，
  回一句「端口 N 上没有本插件拉起的进程；手动起的后端请自己停」。
  先 `SIGTERM`，1.5 秒不退补 `SIGKILL`，还活着就如实报失败。
  面板上 provider 行多一个红色「停止」按钮，只在端口确实在表里时出现。

- **资源预检 `checkModelFit`**。`adopt` 起服务前拿模型体积比可用内存：
  比整机内存还大、或占 `max(freemem, totalmem − 2GB)` 的 80% 以上 → `risky`，
  **不替你起**，要勾「我知道会很卡」才继续；50%–80% → `warn`；拿不到体积 → `unknown`。
  `risky` 时自动加 `--no-mmap`（分页读盘，慢但不吃满内存）。`models` 路由每条模型也带这个结论。
  > 这一版的口径和 `--no-mmap` 都在 0.4.1 被推翻，见上。

- **`bridgeThrottleMs` 配置项**（默认 800）。重活路由两层节流：同一路由上一次没跑完直接拒，
  跑完 800ms 内再来也拒。前端连点不会在宿主机上堆叠起一堆 `llama-server`。设 0 关掉间隔限制。

- **`scanLocalModels` 三道上限**：`maxModels`（默认 300）、`maxEntries`（默认 20000）、
  `~/Downloads` 只扫一层。命中上限就停并在返回值上标 `truncated`，面板说「清单被截断」
  而不是假装扫全了。多了 `npm run check` / `npm test` / `npm run verify` 三个脚本，
  CI 的语法检查从手写 7 个文件改成 `lib/*.js client.js test/*.mjs` 全扫
  —— v0.3.0 加 `lib/config.js`、v0.3.2 加 `lib/defaults.js` 都漏过这份名单。

### 变更

- **`baseUrlCache` 加 30 秒 TTL**。原来只在 `savePanel` / `importPanel` / `launchPanel` 三处清，
  用户在「设置 → 模型」里自己改了 provider 地址之后，路由判定会一直拿旧地址，
  表现是「明明改成本机了，还是不裁剪」。
- **`checkPanel` 改 6 路并发**。原来 `for … await` 串行点灯，4 个本地 provider 全连不上时要
  干等 4 × 1.5 秒，面板转圈六秒。现在每批 6 个 `Promise.all`，单个异常不影响别人，
  外加 `probeEndpoint` 的 try/catch 兜底。
- **`launchTimeout` 夹到 3–600 秒**。原来只有 `Math.max(3, …)`，没上限。
  `waitForEndpoint` 超时且已经 spawn 了进程时，**把它回收掉**再报错（返回里带 `reaped: true`）。
- `statusPanel` 的 `status` 对象里新增 `launched` 数组，面板据此决定给不给「停止」按钮。
- `adoptPanel` 里 `const ctx = Number(...)` 与 `apply(ctx)` 的参数同名遮蔽，改名 `contextTokens`。
- `modelsPanel` 每条模型带 `fit`，顶层带 `truncated` / `scannedEntries`。

### 文档

- README「已知边界」补两条硬话：**资源预检是估算不是保证**（`os.freemem()` 不含 GPU 侧显存，
  本机 32GB 机器 Windows 只报 16.37GB 可见、其中 14.5GB 被 GPU 拿走）；**面板只能停自己起的进程**。
- 「开发」段补 `npm run verify`、6 套测试各自的覆盖面、`bridgeThrottleMs: 0` 为什么必须显式传。
- 控制面板章节的「五块」改成实际编号 ①–⑥（原来有两个 ⑤）。
- bridge 端点清单从 9 条更到 12 条，并写明节流语义。

### 测试

- `test/launcher.mjs` 21 → 41 项：`mergeEnv` 大小写覆盖 / `undefined` 不覆盖、
  `checkModelFit` 四档 + 拿不到体积、`--no-mmap` 只在显式要求时拼（0.4.1 起改 `--load-mode`）、`planLaunch` 透传、
  `stopProcess` 五种路径（SIGTERM 干净收尾 / 补 SIGKILL / 幂等 / 没 pid / 杀不死）、
  `isProcessAlive`（EPERM 算活着）、扫描三道上限、`envPathValue`。
- `test/panel-host.mjs` 16 → 19 组：`adopt` 预检拦截（真实读到这台机器上的 15.8GB 文件，
  `fit.ratio` 1.1 → `risky`）、`confirmHeavy` 之后继续、`stop` 拒绝别人的端口、
  `models` 带 `fit` / `truncated` / `scannedEntries`。

## [0.3.9] - 2026-11-02

- 新增「扫本机 gguf + 一键配置」：`scanLocalModels` 扫 6 个目录（WorkBuddy / AI / models /
  LM Studio ×2 / Downloads），跳过 `.mmproj.`，按体积降序；`adoptPanel` 起服务 → 等
  `/v1/models` → 按后端自报 id 注册 → 试跑，失败带 `stage`。
- `llamaCppAutoArgs` 支持显式 `modelPath`（选了就不再猜）；`planLaunch` 在「端口不在表里
  但给了 modelPath」时按 llamacpp 处理，并回**用户填的**端口而不是表里的。
- 修 `adopt` 在用户没填 provider id 时被塞进空值（原来按 `alias.length > 0` 判断，alias 恒有值）。
- 新增 `test/panel-host.mjs` 的 models / adopt 用例，`test/launcher.mjs` 21 项。
- 已知事故写进 README：真机 spawn 17GB 模型把机器拖死过一次。

## [0.3.7] - 2026-11-02

- `KNOWN_LAUNCHERS` 的 llamacpp 项改成函数式 `candidates(io)`，新增 `workbuddyBinary(io)`
  取 `~/.workbuddy/local-models/bin/` 下最新 build；新增 `llamaCppAutoArgs(io)` 自动捡模型。
- `resolveCommand(known, io)` 内部取 `io.exists`；`planLaunch` 在 `args === null` 时先找
  可执行文件再决定报「没装」还是「要模型」。
- 修 `candidate.includes('\\\\')` 双反斜杠的真 bug（判裸命令永远不成立）。
- `savePanel` 把 `overridden by a home patch` 映射成可执行提示。

## [0.3.2] - 2026-09-XX

- 控制面板全量重写：状态带六徽章、收益条、provider 点灯 + 试跑、导入区、折叠高级配置。
- 新增 `lib/status.js`（面板状态视图模型）与 `lib/import-model.js`（入参校验 → provider id →
  profile 拼装 → 试跑，含「思考模式吃掉正文」时换 `reasoning_effort` 再试一次）。
- `recordTrim` 只在进/出体积真变化时写日志（治掉 193KB 刷屏）。
- 新增 `test/panel.mjs`（36 项）与 `test/panel-host.mjs`（真跑 `apply`）。

## [0.3.1] - 2026-09-XX

- 修 CI：workflow 从不装依赖，而 v0.3.0 的 `lib/config.js` 顶层 import 了
  `@deepseek-ai/schemastery`（仅 devDependencies）→ `ERR_MODULE_NOT_FOUND`。
  加 `npm ci`，并补 `peerDependencies` + `peerDependenciesMeta.optional`
  （运行时由宿主提供，不给装插件的人拉第二份）。
- `package-lock.json` 首次入库。

## [0.3.0] - 2026-09-XX

- 控制面板雏形（`plugins.detail.section` 槽位 + 自建 HTTP bridge）。
- `lib/config.js` 全部字段 `.volatile()`（`dsh-settings` 的 `volatileForm` 只认 volatile 子树）。

## [0.2.x] - 2026-08-XX

- 四层裁剪成型：工具面 `tools.restrict` / 系统提示词段 / context / 工具 schema。
- 接管 `prompt.assemble`（有 `dsh-purge` 时装在它的 slot 外层，头 80 / 尾 96 兜底）。

## [0.1.0] - 2026-08-XX

- 首版：按 provider 判定本地端点，只对本地端点裁剪。
