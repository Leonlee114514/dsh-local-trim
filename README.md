# dsh-local-trim

给本地小模型用的 DSH 裁剪插件。命中本地 provider 时收窄上下文，其余一律原样放行。

![控制面板：接管状态、最近一次装配的裁剪前后字符数、模型 provider 列表、本机模型一键配置与导入](docs/screenshots/panel-overview.png)

DSH 的默认设定是按云端大模型配的：几十个工具、上万字系统提示词。本地模型的窗口通常只有 16K–64K，装不下就报 `CONTEXT_WINDOW_EXCEEDED`。而 DSH 没有「按模型裁工具」的开关 —— `dsh-tools` 的 Config 只有 `mode` / `maxParallel`，agent preset 只能声明插件，唯一的原语 `tools.restrict({ allow })` 也只影响当前 agent 及其子 agent。

这个插件补的就是这一层：

| 面 | 做什么 | 实现 |
|---|---|---|
| 工具面 | 只留白名单里的原生工具（通用默认 15 个；本地编码推荐 10 个） | `tools.restrict({ allow })` 收窄可见工具，接管层再按 `keep` 过滤最终广告面（连绕过 `restrict` 的 scoped 工具如 `cua_run_code` 也不漏） |
| 提示词面 | 默认极简：本地系统提示只留 light-inject，其余段落与 `assembly.contexts` 全不发；`minimalPrompt: false` 可退回按名单选择性裁剪 | `system-prompt/assemble` 瀑布 + 最外层接管，连已写进会话的 `systemUpdates` 也同步改写 |
| 注入面 | 把原 30K+ 系统注入换成一页轻量正文（本机是 220 字符工程纪律） | 原地替换注入段；装了 dsh-purge 时保留它校验用的头 80 / 尾 96 字符 |
| 背景上下文 | 自动注入只放行 `time-context` / `runtime-context` | `agent/pre-step` 按 `source.kind` 白名单过滤；真实对话、工具协议与事件通知照常保留 |
| schema 面 | 截短工具描述与参数说明 | 递归截 `description`，`type` / `properties` / `required` 不动 |

云端 provider 一个字节都不改：未命中路由时 `release(agent)` 撤销全部限制，`restrict` 调用次数为 0，装配阶段直接返回下游结果（同一对象引用）。本地与云端交替使用互不影响。

实测裁剪后本地模型的工具调用能力没有退化：`bash` → `glob` → `read` 两步串行依然正确。

```bash
dsh plugin add dsh-local-trim
```

装完就是开着的：端点自动识别，第一次探测到的本地后端会被写进 profile，不用重启。

---

## 支持的后端

llama.cpp / Ollama / vLLM / LM Studio，本机或局域网都行。端点探测、模型扫描、拉起与停止都按这四家做了适配。

## 安装

### 1. npm（推荐，v0.5.2 起不需要 git）

```bash
dsh plugin add dsh-local-trim
dsh plugin add dsh-local-trim@0.8.0   # 钉版本
```

### 2. 从 GitHub 装（需要机器上有 git）

```bash
dsh plugin add github:Leonlee114514/dsh-local-trim
```

宿主会先跑 `git -c credential.helper= ls-remote -- <repo> HEAD`。没装 git 时两侧报错都指错方向（命令行说 allowBuilds、市场说 pnpm 退出码 9009），DSH 桌面端不自带 git。绕法：固定 40 位 commit sha，走 codeload tarball，pnpm 不需要 git。

### 3. link: 本地调试

```bash
cd ~/.dsh/profiles/desktop
pnpm add link:../../../path/to/dsh-local-trim
```

然后在 `cordis.patch.yml` 末尾 insert。手工拷进 `node_modules` 会被下一次 `pnpm install` 当成无主残留隔离删除。

## 快速开始

装好插件后，配置里两行就能开始裁剪：

```yaml
plugins:
  local-tool-trim:
    config:
      enabled: true
      routes: []      # [] = 自动识别本地端点
```

`routes` 三态：

| 写法 | 含义 |
|---|---|
| 不写 | 只认早期默认的 `local-qwen` |
| `[]` | 自动识别（推荐） |
| `[local-ollama, local-llamacpp]` | 只认列出的 provider 名 |

自动识别先解析 hostname：`127.0.0.0/8`、`localhost`、`0.0.0.0`、`[::1]`、`10.x` / `192.168.x` / `172.16–31.x`、`169.254.x`、`100.64–127.x`、IPv6 ULA `fc00::/7`、`fe80::/10`、`::ffff:127.0.0.1`、`host.docker.internal` 一类容器别名、`.local` / `.internal` / `.localhost` 后缀、单标签主机名。`http://localhost.attacker.com/v1` 不算本地；provider 有 `baseURL` 时以地址为准，名字不作数。

### 确认裁剪真的生效

让 llama-server 把 prompt 落盘：

```bash
llama-server -m model.gguf --port 8090 --jinja -c 65536 \
  --log-prompts-dir ~/.dsh/local-llm/prompts
```

跑一轮对话后取最新文件：

```bash
f=$(ls -t ~/.dsh/local-llm/prompts/*.txt | head -1)
grep -c 'LOCAL LIGHT' "$f"       # 期望 1
grep -c 'PRIME DIRECTIVE' "$f"   # 期望 0
grep -c 'Mindmap editing' "$f"   # 期望 0
```

如果 `PRIME DIRECTIVE` 还是 1，按两步排查：

1. 看自检日志里的 `assemble 接管` 一行。理想值是 `accessor+purge-slot`；显示 `already` 说明外层套着别的实例的包装器。
2. 临时开 `debugWrap: true`，日志里会出现成对的「包装器进入: N 段 / X 字符」与「包装器返回: M 段 / Y 字符」。

## 一步到位

`provision` 让插件自己找端点并写好 provider，不用手写 yaml。

| 值 | 行为 |
|---|---|
| `false` | 不探测 |
| `true`（默认） | 依次探 8090 llama.cpp → 11434 Ollama → 8000 vLLM → 1234 LM Studio |
| `{ endpoint: ... }` | 只探指定端点 |
| `{ endpoints: [...], provider, overwrite }` | 全量控制 |

- 已有可用的本地 provider 时完全不写入。
- provider id 按端口推断：`local-llamacpp` / `local-ollama` / `local-vllm` / `local-lmstudio`。导入模型同样从第一次起就用这个稳定 id（不同端点撞名才带端口），不把首个模型名写进 id；之后对齐换成别的模型，名称也不会过期。
- 窗口从 `/v1/models` 的 `meta.n_ctx`、`meta.n_predict` 读，读不到用保守值。

自动写入的 profile 里有三样东西是必须的，手写时别漏：

1. `compat.thinkingFormat: chat-template` + `chatTemplateKwargs.enable_thinking: { $var: thinking.enabled }` —— pi-ai 按右下角「推理等级」把变量换成 true/false；选 `Off` 不生成思考，选 `High` 开启思考。以前写死 `false` 会让菜单形同虚设。
2. `models[].reasoningEfforts: { off: null, high: high }` —— 公布二元档位并让 `model.reasoning === true`。不写 provider 级 `reasoning` 时默认 Off；导入时勾「默认开启思考」会保存 `reasoning: high`，菜单仍可切回 Off。
3. `headers.Authorization: Bearer local` —— pi-ai 要求有 key 或头，否则抛 `No API key for provider`；llama.cpp 更安静，直接返回空 completion。

旧版插件生成过的 `enable_thinking: false` + `low: low` 会在启动/首次真实请求时自动升级成上面的动态形式（只动本地 provider、只认旧生成形状；用户手调的更细档位或 `reasoningEfforts: false` 不碰）。

不要为了「随便填个值」写 `apiKeyEnv`：环境变量缺失会 `MISSING_CREDENTIAL` → `listModels` 空 → 模型选择器里一个模型都看不到。`chatTemplateKwargs: null` 在 v0.5.7 起会真的清掉旧值。

## 接入四种后端

### llama.cpp

```bash
llama-server -m model.gguf --mmproj mmproj.gguf \
  --host 127.0.0.1 --port 8090 --alias my-local --jinja \
  -c 65536 --n-predict 8192 \
  --cache-type-k q8_0 --cache-type-v q8_0
```

```yaml
providers:
  local-llamacpp:
    displayName: llama.cpp (local)
    api: openai-completions
    baseURL: http://127.0.0.1:8090/v1
    headers:
      Authorization: Bearer local
    defaultContextWindow: 65536      # 必须和 -c 一致
    defaultMaxTokens: 8192           # 必须和 --n-predict 一致
    timeoutMs: 1800000
    streamIdleTimeoutMs: 600000
    compat:
      supportsUsageInStreaming: true
      maxTokensField: max_tokens
      thinkingFormat: chat-template
      chatTemplateKwargs:
        enable_thinking:
          $var: thinking.enabled
    models:
      - id: my-local
        name: My Local
        contextWindow: 65536
        maxTokens: 8192
        input: [text]
        reasoningEfforts: { off: null, high: high }
```

`defaultContextWindow` 只在 provider 重新解析时生效 —— 改完必须重启 DSH。

### 统一的 Off / High 思考开关

插件自动写入/导入/对齐/归并生成的本地模型统一公布 `Off`（关闭思考）与 `High`（开启思考）。DSH/pi-ai 负责按协议分派：`chat-template` 看 `$var: thinking.enabled` 的布尔值，`qwen` / `qwen-chat-template` / `zai` / `together` / `deepseek` 本身也是按 reasoning 真假走二元分支。模型模板若使用 `enable_thinking`（Qwen3 / Qwen3.5 及多数 llama.cpp、vLLM、LM Studio 模板），这一套可直接对应。

边界：它控制的是「模板支持运行时 enable_thinking 开关」的模型。永远思考的推理模型（如固定蒸馏 R1 模板）或根本不思考的普通模型，模板会忽略这个变量；后者可把该模型设为 `reasoningEfforts: false`，菜单就不再显示推理等级。`provision.chatTemplateKwargs: null` 仍是显式退出动态注入的高级选项。

### Ollama

```bash
ollama serve            # 默认 127.0.0.1:11434
ollama pull qwen2.5-coder:7b
```

```yaml
providers:
  local-ollama:
    displayName: Ollama
    api: openai-completions
    baseURL: http://localhost:11434/v1
    headers:
      Authorization: Bearer local
    defaultContextWindow: 32768
    defaultMaxTokens: 4096
```

Ollama 的 `num_ctx` 由模型 Modelfile 决定，得和这里的 `defaultContextWindow` 对齐；`ollama show <model>` 能看到实际值。provider 名带 `ollama` 前缀，自动识别直接命中。

### vLLM

```bash
vllm serve Qwen/Qwen2.5-Coder-7B-Instruct \
  --host 0.0.0.0 --port 8000 --max-model-len 32768
```

```yaml
providers:
  vllm:
    displayName: vLLM
    api: openai-completions
    baseURL: http://192.168.1.9:8000/v1   # 局域网机器也自动识别
    apiKeyEnv: VLLM_API_KEY               # 只有开了 --api-key 才需要，值要真配上
    defaultContextWindow: 32768
    defaultMaxTokens: 4096
    compat:
      maxTokensField: max_tokens
```

### LM Studio

GUI 里打开 **Developer → Start Server**（默认 `127.0.0.1:1234`），Context Length 在模型加载设置里改。

```yaml
providers:
  lmstudio:
    displayName: LM Studio
    api: openai-completions
    baseURL: http://127.0.0.1:1234/v1
    headers:
      Authorization: Bearer local      # LM Studio 不校验
    defaultContextWindow: 16384
    defaultMaxTokens: 4096
```

## 配置参考

```yaml
plugins:
  local-tool-trim:
    config:
      enabled: true
      routes: []                  # [] = 自动识别
      promptTrim: true            # 提示词面 + 注入面
      minimalPrompt: true         # 极简：本地只发 light-inject，其余系统段 / assembly.contexts 全不发
      schemaTrim: true            # schema 面
      provision: true             # 一步到位：探端点并写 provider（对象形态见下）
      autoDetectBaseURL: true
      detectPrivateNetworks: false # 私网 IP / 局域网主机名也算本地；默认只认回环
      selfCheck: true
      debugWrap: false
      toolDescLimit: 140          # 0 = 不截断
      toolParamDescLimit: 90      # 0 = 不截断
      launchCommand: ''           # 面板「拉起」用的命令
      launchTimeout: 180          # 拉起后等端口，3–600 秒；大权重冷加载可调高
      smokeTimeout: 60            # 试跑超时，5–600 秒
      bridgeThrottleMs: 800       # 面板请求最小间隔，0 = 关掉间隔限制
      injectText: ''              # 留空则读 light-inject.md，再退到内置一页纸
      modelDirs: []               # 额外的模型目录，支持 ~
      trustedPanelHosts: []       # 额外放行的 Host 头
      trustedPanelPeers: []       # 额外放行的 TCP 对端地址
      keep: [bash, pwsh, read, write, edit, apply_patch, glob, grep,
             working_directory, job_output, job_list, job_kill,
             todo_write, present, read_image]
      dropSections: [ui:deliverable-file-references, app:web-surface,
                     tool:goal, tool:ralph, tool:session-query, tool:pty,
                     harness:source, tool:mindmap, free-search:engines,
                     dshpg-capabilities, mnemon:routing, plugin:dsh-imagegen,
                     dsh-excel-chat:interaction,
                     dsh-ops:repository-tooling:mode-standard,
                     dsh-ops:repository-tooling:mode-ptc,
                     dsh-ops:repository-tooling:mode-cordis]
      dropContexts: [mnemon:memory-view, mnemon:runtime-memory]
      keepInjectedKinds: [time-context, runtime-context]  # 本地只自动注入这两种上下文
```

两个注意点：

- `keep` 只写**全局工具名**。带上插件命名空间的 scoped 名会让 `tools.restrict` 整批失败。最终广告给模型的 `tools` 还会按 `keep` 再过滤一次：scoped 注册的工具（实测 `cua_run_code`）不遵守 `tools.restrict`，只靠宿主限制会漏进请求头。
- `toolDescLimit` / `toolParamDescLimit` 再往下截会留下半句话，反而降低调用正确率；140 / 90 是实测的平衡点，`0` 表示不截断。

### 极简本地暴露面（默认开启）

本地 provider 默认只让模型看到三样东西，其余全部不进请求：

1. **系统提示**：只有 light-inject 正文。`harness:identity`、`tool:*` 说明、运行时事实、技能/插件说明、`contexts` 一律不发。
2. **工具**：只下发 `keep` 白名单里、宿主实际提供的原生工具 schema。工具调用与结果当然照常往返。
3. **自动注入上下文**：只放行 `time-context` 与 `runtime-context`（见下节白名单）。

真实用户消息、工具调用/结果、事件通知、子代理回报等属于运行协议，不是可裁的背景注入，照常保留。

推荐给本地编码模型的精简 `keep`（10 个，够读写、检索、执行、收后台任务）：

```yaml
minimalPrompt: true
keep: [bash, pwsh, read, write, edit, glob, grep, job_output, job_list, job_kill]
keepInjectedKinds: [time-context, runtime-context]
```

想保留 DSH 原来的工具说明 / 运行时说明，设 `minimalPrompt: false`；非本地的显式 `routeOverrides`（例如豆包）没写 `minimalPrompt` 时维持旧行为，不会被极简默认误伤。

### 自动注入上下文白名单（默认开启）

`dropContexts` 只管 `system-prompt/assemble` 的 `contexts`。`AGENTS.md`、技能目录、记忆插件快照、调试插件的观察消息等都是独立的 `user/message`，来源写在 `source.kind` 上。本地裁剪默认采用**白名单**：只自动注入 `time-context` 和 `runtime-context`，其他任何来源（含未知插件自造的 kind）都不会写入会话、不会发给模型。

```yaml
keepInjectedKinds: [time-context, runtime-context]   # 默认值
# 想额外放行某个插件的来源：
# keepInjectedKinds: [time-context, runtime-context, my-plugin]
# 想彻底关掉白名单、全部放行：
# keepInjectedKinds: ['*']
```

- 只作用于本地 provider；未在 `routeOverrides` 里显式配置的云端 provider 完全不受影响。
- `routeOverrides[provider].keepInjectedKinds` 可按 provider 覆盖；非本地的显式 override 只有自己写了这个字段才会启用白名单。
- **始终保留**的真实交互消息：真实用户输入（`user`）、事件通知（`form: notice`）、agent 间通信（`form: relay`）、显式技能调用（`skill-invocation`）、引用会话（`session-reference`）、子代理回报、审批/回退以及 PTC 控制提醒。它们不属于「自动注入的背景上下文」，被裁剪会直接坏功能。
- 名单里写错名字只是不命中，不会报错；`enabled` 或 `promptTrim` 关闭时整项不生效。
- 删掉的是「不写入会话」的注入：旧会话日志里已经写入的历史消息不会被追溯删除。

### 换成自己的轻量注入

三层优先级，前面的赢：

1. 配置项 `injectText`
2. `$DSH_HOME/local-llm/light-inject.md`（`DSH_HOME` 未设时为 `~/.dsh/local-llm/light-inject.md`）
3. 内置 `DEFAULT_INJECT`（一页纸：身份 + 5 条准则 + 工具速查 + 输出格式）

段名：装了 dsh-purge 就沿用它的段名 `dsh-purge`，没装则写 `local-trim:inject`。读取时两个名字都认，前缀也照旧识别。

## 控制面板

面板在 **设置 → 本地模型裁剪**，也会出现在 **插件页 → dsh-local-trim** 的详情里（DSH 官方 `settings.section` 自动认领，两处是同一块面板）。读写 `cordis.patch.yml` 里的 `local-tool-trim.config`，保存即生效。

| 区域 | 内容 |
|---|---|
| 状态带 | 接管方式（`accessor+purge-slot` / `accessor-native`）、注入正文字符数与来源、一步到位、提示词裁剪 / schema 瘦身、设置是否可写 |
| 裁剪收益 | 最近一次装配的 进→出 字符、省下的百分比、段数、provider、时间；云端显示「未裁剪」 |
| 模型表 | 端点指示灯、试跑、拉起、停止、删除、后端实况、对齐、对账、归并重复 provider |
| 本机模型 | 扫 `modelRoots`、认 GGUF 魔数 / Ollama blob、VRAM 预检、端口跟文件走、试跑冷加载重试 |
| 高级配置 | 开关、阈值、三个名单、注入正文、拉起命令、各种超时 |

模型表里的几个动作值得说明：

- **点灯**：`GET /v1/models`，15 秒缓存，并发不串行。
- **试跑**：发一条「只回一个字：好」的真实请求，回毫秒数与回复。
- **停止**：`SIGTERM` → 1.5 秒不退 `SIGKILL`；Windows 走 `taskkill /PID /T /F` 杀整棵树。只停自己 spawn 且登记在内存表里的 pid，重启后表是空的。
- **删除**：走 `settings.mutate` unset，不是 update。继承来的 provider 删不掉，会回读确认并说明原因。
- **「N 模型」**：读后端实况，四态 —— 一致 / 后端还有没注册的 / 配置里有已消失的 / 全都不在了。
- **对齐**：把 `models:` 改成后端真有的那份，活着条目原样保留，连不上就不写，不会对齐成 0 个。Ollama 额外读 `/api/show` 的 `capabilities`，只留能对话的模型；`nomic-embed-text` 这类向量模型不会补进来。没有能力信息时保守保留，不靠名字猜。
- **对账**：启动时自动跑一次，**默认只报告、不写配置** —— 发现「整条后端都不可用」或「有模型后端没有」时只记日志并在状态下说明，绝不自动删 provider。要恢复自动清理，显式设 `provision.reconcileApply: true`；`provision.reconcile: false` 则连报告都关掉。后端明确标成不能对话的模型（`/api/show` 的 capabilities）只在对账真正执行时才摘。
- **归并重复项**：同一个后端被导入或按模型注册了多次（例如 `local-ollama`、`local-ollama-qwen3-5-9b`、`local-ollama-gemma4-12b`）时，状态区会出现黄色提示和「归并重复项」按钮。先预览、再确认；存活对话模型最多的那条 profile 与调参优先（平手取通用名），模型取各条**声明且存活**的并集，忽略 embedding。归并结果固定写回通用后端 id，旧 slug id 一律删除；自动生成的旧显示名一并纠正，自定义显示名保留。只并同一规范化端点，不碰云端配置。

### 面板的三个常见问题

**升级后默认值不生效。** `keep` / `dropSections` / `dropContexts` 只要被保存过，就以用户配置的身份固化了。v0.5.4 起会自动识别「这是不是某个旧默认值的变体」，按当前默认值解释：橙色提示 + 一行日志，配置文件一个字节不动。判据三条 —— 出现旧默认值没有的名字就不动、删减超过两成就不动、保留你自己的删减。

**保存报「被 home patch 覆盖」。** 整段写在 profile 的 `cordis.patch.yml` 里时，`settings.update` 要求合成结果与写入值完全一致。改文件，或删掉 `config:` 段。

**面板不出现。** 设置入口的槽位 `settings.section` 由 `@deepseek-ai/dsh-client-ui-settings-general` 声明，插件详情里的同款入口由 `@deepseek-ai/dsh-client-ui-plugin-manager` 自动认领；两者都只随 `dsh-web-app` 提供。headless / sdk / acp profile 画不出面板，但裁剪照常生效。

## 启动自检

启动时自检 11 项，写 `$DSH_HOME/local-llm/local-trim.log`（`DSH_HOME` 未设时为 `~/.dsh/local-llm/local-trim.log`）：tools / systemPrompt / dsh-purge（可选）/ assemble 接管 / 轻量注入正文 / 工具白名单 / 裁剪段落 / 生效路由 / schema 瘦身 / 一步到位 / client 半边。

- 结论只写变化：`[800, 2500, 6000]` ms 三次重试 + 6500 ms 复核，结论变了才补一行，没变一个字都不说。
- client 半边三态：`✓` 有宿主 / `·` 没有宿主（用 `·` 不用 `✗`，headless profile 属正常）/ `…` 待探测。
- 关掉：`selfCheck: false`。
- bridge 路由挂在 `/api/dsh-local-trim/{describe,save,probe,log,status,check,import,test,launch,stop,models,adopt,delete,align,reconcile}`。

## 八个踩过的坑

1. `tools.restrict` 只认全局工具名。传 scoped 名会让整批失败，得从错误消息里抠出被拒的名字、下一轮跳过。
2. waterfall 的 `next()` 不收参数。裁剪要在 `await next()` 之后对返回值做。
3. 别跟 dsh-purge 的 400 ms 心跳抢 `slot.rewrite`。要转发 guard symbol —— **而且是一组**：`dsh-purge-safe` 2.0.5 认 `Symbol.for('dsh-purge-safe.assembleGuard')`，更早的认 `Symbol.for('dsh-purge.assembleGuard')`。只转后者会让 purge 找不到 slot、重装访问器把本插件压进内层，注入一个字都裁不掉（实测 15000/15000）而自检照样绿。
4. 注入段必须 `interpolate: false`，且保留头 80 / 尾 96 字符。宿主 `dsh-agent-loop` 会检查 `globalThis.__dshPurgeHungPrompt()` 的头尾是否还在，缺一个就把整份原文再前置一遍。
5. `llm-pi-ai` 改 `defaultContextWindow` 要重启实例才生效。
6. 热重载会留下上一实例的包装器，必须叠加而不是跳过 —— 用每次 `apply` 不同的实例 token，不能靠全局布尔。
7. `.volatile()` 字段是活引用，必须每次现读（`resolveConfig(config)` 逐键 `.get()`）。
8. **带 `complete: true` 的段是「唯一系统提示词」**：宿主在瀑布跑完之后
   `presentation.sections = [completeSection]`，且正文取的是**注册时**的定义而不是瀑布返回值。
   删它、或在旁边补一段注入，都会被宿主整块丢掉且不留日志 —— 只能在原地换它的正文。
   而且写完 `sections` 还得改 `systemUpdates`（宿主用**瀑布之前**的快照算），否则装配看着裁了、
   模型收到的还是原文。0.2.2 上连 `complete` 标志都会被 `{...assembled}` 丢掉，得靠
   「交出去 N 段、回来 1 段」的形状认。触发者不止 dsh-purge：`dsh-persona` 的 `complete`
   配置项、任何第三方插件的 `complete: true` 都走这条路 —— 所以判据按标志认，不按段名认。

## 跨平台

CI 跑 ubuntu-latest（Node 20 / 22 / 24）+ windows-latest + macos-latest（Node 22）。

| | Windows | macOS | Linux |
|---|---|---|---|
| 用户目录 / 数据目录 | `%USERPROFILE%` / `%LOCALAPPDATA%` | `~` / `~/Library/Application Support` | `~` / `$XDG_DATA_HOME` |
| 找 ollama | `%LOCALAPPDATA%\Programs\Ollama`、`Program Files`、`~/AI/ollama`、PATH | `.app` 包内、Homebrew、PATH | `/usr/local/bin`、`/usr/bin`、`/snap/bin`、PATH |
| 找 llama-server | `%LOCALAPPDATA%\llama.cpp`、`~/AI/llama.cpp`、`~/AI/llamacpp/bin`、`~/llama.cpp/build/bin`（含 `Release` 与 `~/AI/` 下的源码树）、WorkBuddy build、PATH | Homebrew、`/usr/local/bin`、PATH | 同 macOS |
| 找 vLLM / LM Studio | `LM-Studio\lms.exe`、`Program Files`、PATH | `.app` 包内、PATH | `/usr/local/bin`、PATH |
| 扫权重 | `~/models`、`~/llama.cpp/models`、`~/AI/models`、`~/Downloads`、`%LOCALAPPDATA%\ollama\models` | `~/models`、`~/llama.cpp/models`、`~/.cache/llama.cpp`、`~/.ollama/models`、LM Studio 数据目录 | `~/models`、`~/.ollama/models`、`/usr/share/ollama/.ollama/models`、`/usr/lib/ollama/models`、`/opt/ollama/models` |
| 显存探测 | `nvidia-smi`（system32，靠 PATH） | `nvidia-smi` / `rocm-smi` / `sysctl hw.memsize` | `nvidia-smi` / `rocm-smi` |
| 拉起 / 停止 | spawn + `taskkill /T /F` | spawn + 信号 | spawn + 信号 |

只有真机才验得了的三样：`stopProcess` 的 Windows 分支走真 `taskkill`、`runDetached` 的 `.cmd` 分支走真 `cmd.exe`、`client.js` 走真 `window` 替身。所以 `bridge.mjs` 与 `client.mjs` 在 win / macos 上另跑一遍；`launcher.mjs` 的 Windows 分支靠 `input.platform` / `input.execFile` 注入，在 Linux 上也能覆盖。

### 环境变量

| 变量 | 作用 |
|---|---|
| `DSH_LOCAL_MODELS_DIR` | 自己的模型目录，优先级最高。网络盘也认：`DSH_LOCAL_MODELS_DIR=\\NAS\share\models` |
| `OLLAMA_MODELS` | 排到 Ollama 候选最前（目录须含 `manifests` / `manifests-v2` / `blobs`） |
| `OLLAMA_BIN` | 自己的 ollama 二进制 |
| `LLAMA_SERVER_BIN` | 自己的 llama-server 二进制 |

配置项 `modelDirs` 可以再补几个目录，支持 `~`。参数能力靠 `--help` 探测：老版 llama-server 没有 `--fit` 就自动换 `--n-gpu-layers 99`，且不下发 KV 量化。

## 兼容的宿主版本

`0.6.0` 起同时适配 **DSH 0.2.2 与 0.3.0**；`0.8.2` 起再加上 **DSH 0.4.0**（在 `0.4.0-rc.2` 上验证）。三版共用同一份代码，靠能力探测分流，不做版本号判断。

0.4.0 改动里与插件直接相关的两处（0.8.2 已跟进）：

- `tools.getAll(agent)` 返回受限后的视图。插件现在先释放旧限制、在未受限视图上枚举、再重装白名单，面板里扩项/缩项都能即时生效。
- 新增三类不带 `form` 的功能性消息 `user-question-reply`、`schedule`、`session-auto-resume`。它们已加入 `INTERACTIVE_MESSAGE_KINDS`，本地路由下不再被注入白名单误丢。

`0.6.1` 起**不依赖 dsh-purge**：带 `complete: true` 的段（`dsh-persona` 的 `complete` 配置、purge-safe 的 minimal 预设、任何第三方插件注册的完整段）一律原地换正文，装配返回值与会话里的系统消息两道关一起改。没有 purge 的机器上行为完全一致。

0.3.0 改动的四处都**不会抛在显眼的地方**，所以这里列清楚它们各自会让什么静默失效：

| 0.3.0 的改动 | 不跟上会怎样 | 插件怎么分流 |
|---|---|---|
| `tools.schemas()` / `definitions()` 被删 | 工具面裁剪整块失效，面板照样显示「白名单 15 项」 | 先 `getAll(agent)`，失败退回 `schemas(agent)`；两个都抛才放弃 |
| `restrict` 拒绝文案 `global` → `inherited` | 被拒的 scoped 名抠不出来，每轮整批不裁剪 | 正则两种措辞都认，允许混搭 |
| `WebRoute.auth` 默认 `'required'` | 没有 Peer 时面板路由整片 503 | 16 条路由显式 `auth: 'anonymous'`（回环口，安全由自带 `guard()` 管） |
| `sessionProjections.stateOf()` 标 deprecated | 每轮装配刷一条 warn，日志被填满 | 先 `agent.model.current()`，投影只作兜底 |

`engines.dsh` 仍是 `>=0.1.7-rc.1`：宿主的兼容检查带 `includePrerelease: true`（`dsh-app-boot/src/plugin-compatibility.ts:51`），prerelease 版本本来就在范围内，不需要放宽区间。**这个区间不是装饰**：不满足时宿主直接拒绝加载并抛错（`dsh-app-boot/lib/index.js:3054-3055`），不是警告；要强行装得用 `dsh plugin allow-version` 给具体版本开豁免。所以这里不写上界 —— 真正的兼容性由上面四条能力探测保证，写死上界只会在新版本上把插件误判成不可用。

`test/compat.mjs` 把上面四条钉成回归，判据是「restrict 真的被调到了」而不是「没抛错」。

## 已知边界

- 只做进程内裁剪，不碰权重、不改第三方源码。
- dsh-purge 是可选增强，不是前提。
- 不改你已经写好的 provider 配置。0.5.3 之前的 `apiKeyEnv` 需要自己删掉或配值。
- llama.cpp 调参只到「一组能跑的默认值」：`--n-gpu-layers auto --fit on --cache-type-k/v q8_0 -c 65536 --n-predict 8192`。
- 资源预检是估算不是保证：`hostBytes = sizeBytes − gpuBytes`，`reserveMb` 默认 2048 MiB（夹 0–262144）。
- 面板只能停自己拉起的进程（内存表，重启即空）。

## 开发

```bash
npm run verify         # check + test：29 个文件语法 + 16 套单元 + 跨平台推演
npm run check          # 逐文件 node --check
npm run test           # 全部套件
npm run test:portable  # 三平台路径推演
npm run test:sim       # 模拟宿主
node test/selfcheck.mjs   # 单套：三个场景
```

## License

MIT
