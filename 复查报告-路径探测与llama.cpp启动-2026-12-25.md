# dsh-local-trim 路径探测与 llama.cpp 启动逻辑复查报告

**日期：** 2026-12-25
**项目：** `dsh-local-trim` v0.7.0（`C:\Users\Lyonl\Desktop\dsh-local-trim`）
**范围：** 启动探测、可执行文件 / 模型 / 权重路径的查找与回退、存在性判断、候选顺序与去重、Windows 路径处理、错误文案一致性、相关回归测试。
**基线：** `npm run verify` 在本轮修改前已通过；仓库此前已包含 commit `77e5364`（Windows 便携包 `~/AI/llamacpp/bin` 探测）及其他路径改动。本轮在此基础上做系统性复核。

---

## 1. 结论摘要

本轮共确认 **7 处路径探测 / 文案 / 去重类缺陷**，全部按最小改动修复，新增 **9 条回归测试**。
- `npm run verify`：**EXIT=0，全量通过**（单元、跨平台模拟 linux/darwin/win32、模拟平台套件、面板宿主集成）。
- 真机实测 `planLaunch({ port: 8090 })`：修复前返回 `ok:false`（「llama.cpp 需要模型文件才能起…」），修复后返回 **`ok:true`、`source:"discovered"`**，命中 `C:/Users/Lyonl/AI/llamacpp/bin/llama-server.exe`，自动选中本机 Heretic 分片模型，并生成完整参数（`-m`、`--port 8090`、`--alias`、`--cache-type-k/v q8_0`、`-c 65536`、`--n-predict 8192` 等）。
- 变异验证：在临时副本中删掉候选路径 `~/AI/llamacpp/bin/llama-server.exe` 后，回归测试立即失败（`EXIT=1`，提示「AI/llamacpp/bin/llama-server.exe 必须在候选表里」）。

---

## 2. 路径探测位置与候选路径集合（复核清单）

### 2.1 可执行文件候选（`lib/launcher.js` 的 `KNOWN_LAUNCHERS`）

**llama.cpp**（`id: 'llamacpp'`，端口 8090）：

| 顺序 | 候选 | 来源 |
|---|---|---|
| 1 | `process.env.LLAMA_SERVER_BIN`（本轮起做去空白 / 去成对引号 / `~` 展开） | 显式环境变量 |
| 2 | `%LOCALAPPDATA%/llama.cpp/llama-server.exe` | Windows |
| 3 | `~/AI/llama.cpp/llama-server.exe` | Windows |
| 4 | `~/AI/llamacpp/bin/llama-server.exe` | Windows 便携包 / 手工安装 |
| 5 | `~/AI/llamacpp/llama-server.exe` | Windows 便携包根目录 |
| 6 | `~/llama.cpp/build/bin/llama-server.exe` | 源码编译 |
| 7 | `~/llama.cpp/build/bin/Release/llama-server.exe` | MSVC 源码编译 |
| 8 | `~/AI/llama.cpp/build/bin/llama-server.exe` | `~/AI` 下的源码树 |
| 9 | `~/AI/llama.cpp/build/bin/Release/llama-server.exe` | `~/AI` 下的 MSVC 源码树 |
| 10 | `~/.workbuddy/local-models/bin/<最新数值 build>/llama-server.exe` | WorkBuddy 兼容 |
| 11 | `llama-server.exe`（Windows）/ `llama-server`（POSIX） | PATH（Windows 另试 cwd、PATHEXT） |

macOS：`/opt/homebrew/bin/llama-server`、`/usr/local/bin/llama-server`、裸名。
Linux：`/usr/local/bin/llama-server`、`/usr/bin/llama-server`、裸名。

**其他后端：**
- **Ollama**：`OLLAMA_BIN` →（Windows）`%LOCALAPPDATA%/Programs/Ollama/ollama.exe`、`C:/Program Files/Ollama/ollama.exe`、`~/AI/ollama/ollama.exe`；（mac）`/Applications/Ollama.app/Contents/Resources/ollama`、`/opt/homebrew/bin/ollama`、`/usr/local/bin/ollama`；（linux）`/usr/local/bin/ollama`、`/usr/bin/ollama`、`/snap/bin/ollama`；裸名 `ollama`。
- **vLLM**：`VLLM_BIN`、`vllm(.exe)`、裸名 `vllm`。
- **LM Studio**：`LMSTUDIO_BIN` →（Windows）`%LOCALAPPDATA%/LM-Studio/lms.exe`、`C:/Program Files/LM Studio/resources/app/.webpack/lms.exe`；（mac）`/Applications/LM Studio.app/Contents/Resources/app/.webpack/lms`、`/usr/local/bin/lms`；（linux）`/usr/local/bin/lms`、`/usr/bin/lms`；`lms(.exe)`、裸名 `lms`。

**PATH 解析** `whichOnPath`：读 `PATH` / `Path`（大小写不敏感）→ Windows 按 `PATHEXT`（缺省 `.com/.exe/.bat/.cmd`）+ 末尾补 `.`；POSIX 只试裸名。

### 2.2 模型 / 权重目录

- `modelRoots()`：`DSH_LOCAL_MODELS_DIR`（最前）→ `~/models` → `~/llama.cpp/models` → `~/.cache/llama.cpp` → `~/.lmstudio/models` → `%LOCALAPPDATA%/LM-Studio/models` → `~/.workbuddy/local-models`。
- `localModelDirs()`：上述 roots 各自 `/files` → `~/.workbuddy/local-models/files` → 摊平的 roots（去掉 workbuddy）→ `~/AI/models` → `%LOCALAPPDATA%/LM-Studio/models` → `~/Downloads`。
- 面板 `modelDirsForPanel()`（`lib/index.js`）：配置项 `modelDirs` → `DSH_LOCAL_MODELS_DIR` → `localModelDirs()`，展开 `~` 后去重。
- `ollamaModelRoots()`：`OLLAMA_MODELS` →（Windows）`~/.ollama/models`、`%LOCALAPPDATA%/ollama/models`、`~/AI/models/ollama`；（mac）`~/.ollama/models`、`/usr/share/ollama/.ollama/models`；（linux）`~/.ollama/models`、`/usr/share/ollama/.ollama/models`、`/usr/lib/ollama/models`、`/opt/ollama/models`。仅接受看起来像 Ollama 存储（有 `manifests` / `manifests-v2` / `blobs`）的目录。
- 模型挑选 `llamaCppAutoArgs()`：显式 `modelPath` 优先；否则遍历 `io.dirs`（默认 `localModelDirs()`）→ 每个目录里 `.gguf` 且非 mmproj 投影 → 若目录有 `local_model.gguf` 仅保留它 → 全目录比较体积取最大；体积读不到退化为目录顺序第一个。
- `scanLocalModels()`：同样目录源，递归扫描（默认 `maxEntries 20000`、时间预算 4s、目录 inode 去重、`Downloads` 仅一层）；`~/.ollama` 存储另由 `scanOllamaModels()` 合并。
- 其他：`workbuddyRoot()`、`workbuddyBinary()`、`modelsDirHint()`（Ollama 默认模型目录提示）、`modelsDirHint` 的 `OLLAMA_MODELS` 检测。

---

## 3. 问题清单

### P1（高）自动拼参数只扫模型根目录顶层，隐藏在多级子目录里的模型永远找不到

- **位置：** `lib/launcher.js` → `llamaCppAutoArgs()` 的目录扫描循环（原约第 768–798 行）。
- **触发条件：** 调用 `planLaunch({ port: 8090 })` 且未传 `modelPath`（一键拉起 / 任意未预选模型的调用方）；权重位于多层目录，例如本机真实布局 `~/AI/models/gguf/qwen4-35b-a3b/Heretic-v3-UD-IQ4_XS/<分片>.gguf`。
- **误报内容：** `llama.cpp 需要模型文件才能起，插件不替你猜。已找到 C:/Users/Lyonl/AI/llamacpp/bin/llama-server.exe，在高级配置里填一条完整命令即可（例如：…）`。
- **影响：** 面板扫描（`scanLocalModels` 会递归）能列出 Heretic，但「一键拉起」不传 `modelPath` 时认为无模型；同一台机器两套结论。真机实测修复前 `ok:false`。
- **修复：** `llamaCppAutoArgs` 按 `scanLocalModels` 的规则递归子目录：目录深度上限默认 8、条目上限默认 20000、时间预算默认 4000ms、目录身份（dev:ino）去重、`Downloads` 仅扫一层；保留 `local_model.gguf` 优先与「全目录挑最大」语义；`io.statIsDir` / `io.dirId` / `io.now` / `io.maxScanMs` / `io.maxDepth` / `io.maxEntries` 可注入。

### P2（中）`DSH_LOCAL_MODELS_DIR=~/...` 不展开 `~`

- **位置：** `lib/launcher.js` → `modelRoots()`（`custom` 直接 `toSlash`，未过 `joinPath`）。
- **触发条件：** 环境变量 `DSH_LOCAL_MODELS_DIR=~/models`（README 明确支持 `~`）。
- **误报内容：** 根目录清单里出现字面量 `~/models`；`localModelDirs()` 中 `<展开后>/files` 存在，但摊平的 `~/models` 仍是字面量（不能扫描），设置该变量的摊平目录会被当成不存在，表现为「一个模型都没有」/「需要模型文件」。实测 `modelRoots()[0]` 原为 `"~/probe-models"`，`localModelDirs()` 含字面量且不含展开后的平铺目录。
- **影响：** 用户用约定环境变量指向权重目录时静默失效。
- **修复：** `if (custom.length > 0) roots.push(joinPath(custom))`，返回前 `uniq()`；`localModelDirs()` 同样改用 `uniq()`。

### P3（中）`OLLAMA_MODELS=~/...` 不展开 `~`

- **位置：** `lib/launcher.js` → `ollamaModelRoots()`（`fromEnv` 只用 `toSlash`）。
- **触发条件：** `OLLAMA_MODELS=~/...`。
- **误报内容 / 影响：** 扫描字面量 `~/...`，Ollama 权重整库扫空（面板显示 0 个 Ollama 模型），无报错。
- **修复：** `joinPath(fromEnv)`；结果同时按（Windows 小写）去重。

### P4（中）mmproj 投影文件名识别过窄，投影会被当成主模型

- **位置：** `lib/launcher.js` → `llamaCppAutoArgs()` 的 `.gguf` 过滤（仅 `/\.mmproj\./i`）；`scanLocalModels()` 的 `mmproj:` 字段（仅 `/\.mmproj\./i`）。
- **触发条件：** llama.cpp 官方 mtmd 常见命名 `mmproj-BF16.gguf` / `mmproj-model-f16.gguf`（前缀、连字符，不是 `.mmproj.`）；目录里只有投影，或 `ggufMeta:false` / 超出元数据读取预算时。
- **误报内容 / 影响：** `llamaCppAutoArgs` 从未读 GGUF 元数据，仅看文件名，直接把 `-m <mmproj>` 拼成主模型 —— llama-server 可能起得来但答不了正常对话；`scanLocalModels` 在未读元数据时把投影标成 `mmproj:false`，面板允许用户选它。真机权重目录里同批文件就是 `mmproj-BF16.gguf` 风格。
- **修复：** 新增共用 `looksLikeMmprojName(name)`（匹配 `.mmproj.`、`^mmproj[-_.]`、`[-_.]mmproj[-_.]`），两处引用同一规则。既有 `general.type === 'mmproj'` 元数据判定保持不动。

### P5（中）显式 `*_BIN` 环境变量未规范化；Windows 候选去重区分大小写 / 斜杠方向

- **位置：** `lib/launcher.js` → `KNOWN_LAUNCHERS` 各 `candidates()` 直接使用 `process.env.OLLAMA_BIN / LLAMA_SERVER_BIN / VLLM_BIN / LMSTUDIO_BIN`；`uniq()` 原按原串比较。
- **触发条件：** 用户设置 `LLAMA_SERVER_BIN="C:\Program Files\...\llama-server.exe"`（成对引号）、带前后空白、或 `~/AI/llamacpp/bin/llama-server.exe`；同一路径以 `C:\x\...` 与 `C:/x/...` 或不同大小写出现。
- **误报内容 / 影响：** 带引号 / 带空白的值 `exists=false`，明明指定了路径仍报「本机没找到」；`~` 不展开；`tried` 清单在同一路径的大小写 / 斜杠变体上重复，多花探测且提示重复。
- **修复：** 新增 `envBinary()`（trim → 去成对引号 → `~` 开头的经 `joinPath` 展开）；四个后端统一使用并添加 `binEnv` 字段（错误文案据此提示）；`uniq()` 改 trim + Windows 键 `toSlash(item).toLowerCase()` 去重保序。

### P6（中）`whichOnPath` 不认 Windows PATH 的带引号目录；POSIX PATH 空项被丢弃

- **位置：** `lib/launcher.js` → `whichOnPath()` / `pathValueToDirs()`。
- **触发条件：** Windows PATH 中某项带双引号（如 `"C:\Program Files\Tool"`）；POSIX `PATH=/a::/b` 或结尾冒号（空项语义为当前目录）。
- **误报内容 / 影响：** 已安装且已在 PATH 中的可执行文件找不到（Windows 引号目录拼出非法路径）；POSIX 下放在 PATH 空项（cwd）对应的 `llama-server` 找不到。
- **修复：** 目录项 trim + 去成对双引号；Windows 空项仍跳过并在末尾补 `.`；POSIX 空项替换为 `.`。

### P7（中）「找不到」错误文案把「探测范围没覆盖」说成「没装」，且不列出找过的模型目录

- **位置：** `lib/launcher.js` → `planLaunch()` 两处 `probe.command === null` 分支（原 `本机没找到 …` / `没找到 …`）；`llamaCppAutoArgs` 无模型分支在 `planLaunch` 中拼出的错误文案。
- **触发条件：** 可执行文件装在候选表之外的位置；或二进制找到、模型目录均为空（或布局未覆盖）。
- **误报内容：** 仅一句「本机没找到 llama.cpp 的可执行文件」/「没找到 Ollama 的可执行文件」；模型失败只说「需要模型文件才能起」，不告诉用户找过 `~/AI/models` 等哪些目录。
- **影响：** 用户无法区分「真没装」与「装了但没在探测范围」，也不知道可用 `LLAMA_SERVER_BIN` / 自定义启动命令覆盖；排障时以为插件没扫盘。
- **修复：** 抽出 `missingBinaryError(known, port, probe)`：明确说明「只说明不在已探测的候选里，不等于没装」，带 `known.binEnv` 环境变量提示与完整 `已查：…` 列表；无模型文案追加「找过这些模型目录：…（.gguf，.mmproj. 投影不算）」。

### 配套修复（非生产行为）

- **`lib/index.js` `expandHome` 与 launcher 重复实现：** 改为 `joinPath(String(dir ?? '').trim())`，统一 `~` / `~\` 展开、斜杠归一与 `..` 归一，避免面板 `modelDirsForPanel` 与 `localModelDirs()` 对同一目录产生不同字符串。改动文件：`lib/index.js`（第 77 行新增 `joinPath` 导入，约第 3434 行替换 `expandHome`）。
- **测试 brittleness：** `test/launcher.mjs` 的 `runDetached` 用例原来断言 `variantsOf(子进程env) === variantsOf(process.env)`。本机执行环境的宿主环境自带大小写重复键（`NO_PROXY/no_proxy`、`HTTP_PROXY/http_proxy`、`HTTPS_PROXY/https_proxy` 三对），`variantsOf(process.env)=3`，而 `mergeEnv` 正确去重后子进程为 `0`，导致与生产逻辑无关的失败。改为断言子进程环境 `variantsOf === 0`（`mergeEnv` 正确性断言仍保留 PATH 单键 / PATH 值不变）。

---

## 4. 已做修复与改动文件

| 文件 | 改动 |
|---|---|
| `lib/launcher.js` | ① `envBinary()` + 四个 `KNOWN_LAUNCHERS.*.binEnv`；② `uniq()` 规范化去重；③ `modelRoots()` / `localModelDirs()` 的 `~` 展开与统一去重；④ `ollamaModelRoots()` 的 `~` 展开与去重；⑤ 新增 `looksLikeMmprojName()`，`llamaCppAutoArgs` 与 `scanLocalModels` 共用；⑥ `llamaCppAutoArgs` 递归扫描（预算 / 深度 / 目录身份 / Downloads 浅扫）；⑦ `missingBinaryError()` 统一文案；⑧ 无模型文案带找过的目录；⑨ `whichOnPath()` 引号 PATH 与 POSIX 空项处理。 |
| `lib/index.js` | `expandHome` 复用 `joinPath`，统一面板模型目录路径展开；新增 `joinPath` 导入。 |
| `test/launcher.mjs` | 新增 3 条测试；扩展既有「要模型文件」用例断言「找过这些模型目录」；修正 `runDetached` 环境变体断言。 |
| `test/portable.mjs` | 新增 6 条跨平台可运行测试（含 Windows 专用分支）；补充 `ollamaModelRoots`、`whichOnPath` 导入。 |
| `复查报告-路径探测与llama.cpp启动-2026-12-25.md` | 本报告。 |

> 说明：工作区在本轮开始前已有其它未提交改动（`lib/config.js`、`lib/index.js` 其他部分、`package.json`、`test/route-override.mjs`），不属于本轮修改，未动及、未提交。

---

## 5. 新增回归测试列表

### `test/launcher.mjs`

1. **`Windows：每个受支持的 llama.cpp 布局单独存在时 planLaunch 都生成完整启动参数`**（第 173 行）
   - 覆盖 8 个 Windows 布局（便携包 `AI/llamacpp/bin`、`AI/llamacpp`、`AI/llama.cpp` 根、源码编译 `build/bin` 与 `build/bin/Release`、`AI/llama.cpp` 下两套源码编译、`%LOCALAPPDATA%/llama.cpp`）；
   - 每个布局只允许该二进制存在，断言候选表包含该路径、`planLaunch` 命中正确 `command` 且含 `-m`、`--port 8090`、`--alias`、`q8_0` KV、`-c 65536`、`--n-predict 8192`。
2. **`找不到的文案说明「不等于没装」，并带环境变量覆盖与完整已查清单`**（第 220 行）
   - 断言错误文案含 `不等于没装`、`LLAMA_SERVER_BIN`、`已查：` 与完整 `tried`。
3. **`扫本机 gguf：mmproj-BF16.gguf 这种官方投影命名，不读元数据也标为 mmproj`**（第 500 行）
   - `ggufMeta:false` 下断言 `mmproj-BF16.gguf` 的 `mmproj === true`，普通 `main.gguf` 为 `false`。

既有用例扩展：`装了 llama.cpp 但没给模型` 增加 `/找过这些模型目录/` 断言；`runDetached` 用例环境变体断言改为 0 个双键。

### `test/portable.mjs`

1. **`modelRoots：DSH_LOCAL_MODELS_DIR 里的 ~ 展开成真实目录，平铺权重能被扫到`**（第 195 行）
2. **`ollamaModelRoots：OLLAMA_MODELS 里的 ~ 同样展开`**（第 208 行）
3. **`llamaCppAutoArgs：多层权重目录（gguf/<家族>/<变体>/<分片>）里找得到最大主模型`**（第 218 行）
   - 假目录树 `root/gguf/qwen4-35b-a3b/Heretic-v3-UD-IQ4_XS/`，含两个分片与 `mmproj-BF16.gguf`；断言选体积最大的第一分片并生成完整参数。
4. **`llamaCppAutoArgs：目录里只有 mmproj-BF16.gguf 这类投影命名时算没有模型`**（第 255 行）
5. **`candidates：显式 *_BIN 的空白/成对引号/~ 规范化，Windows 上路径变体去重`**（第 268 行）
6. **`whichOnPath：Windows 带引号的 PATH 项能命中；POSIX 空项按当前目录处理`**（第 288 行）

---

## 6. 验证结果

### 6.1 `npm run verify`

命令：`npm run verify`（`npm run check && npm test`，含 `test:unit`、`test:portable`、`test:sim`、`test:host`）

- **结果：`EXIT=0`，全量通过。**
- 覆盖摘要（来自本次运行日志）：
  - 单元：`test/launcher.mjs` **91 项通过**；`test/portable.mjs` **45 项通过**；其余 `test:unit` 套件全部通过（`npm test` 链式 `&&` 走完）。
  - `test:portable`：`platform-sim.mjs linux/darwin/win32` 均输出 `PASS：… 路径推导正常，候选表无 Windows 残留、无 undefined、无重复`；`test/portable.mjs` 在目标平台模拟下 45 项通过。
  - `test:sim`：`=== 模拟平台（linux / darwin）全部通过 ===`。
  - `test:host`：`=== 面板宿主侧集成全部通过 ===`。

### 6.2 真机 `planLaunch` 实测（本机真实安装 + Heretic 分片权重）

环境事实：
- 可执行文件：`C:\Users\Lyonl\AI\llamacpp\bin\llama-server.exe`（真实存在）。
- 权重：`C:\Users\Lyonl\AI\models\gguf\qwen4-35b-a3b\Heretic-v3-UD-IQ4_XS\Qwen4-35B-A3B-Uncensored-Heretic-v3-UD-IQ4_XS-00001-of-00002.gguf`（19.11 GB）与 `…-00002-of-00002.gguf`（10.73 GB）。

调用：`planLaunch({ port: 8090 })`（不传 `modelPath`）

结果（修复后）：
- `ok: true`，`source: "discovered"`
- `command: "C:/Users/Lyonl/AI/llamacpp/bin/llama-server.exe"`
- `model: "C:/Users/Lyonl/AI/models/gguf/qwen4-35b-a3b/Heretic-v3-UD-IQ4_XS/Qwen4-35B-A3B-Uncensored-Heretic-v3-UD-IQ4_XS-00001-of-00002.gguf"`
- `picked.reason: "没指定模型，在本地目录里挑了体积最大的一个"`
- `modernEngine: true`，`cacheType: "q8_0"`
- `args`：
  ```json
  ["-m","C:/Users/Lyonl/AI/models/gguf/qwen4-35b-a3b/Heretic-v3-UD-IQ4_XS/Qwen4-35B-A3B-Uncensored-Heretic-v3-UD-IQ4_XS-00001-of-00002.gguf","--host","127.0.0.1","--port","8090","--alias","Qwen4-35B-A3B-Uncensored-Heretic-v3-UD-IQ4_XS-00001-of-00002","--n-gpu-layers","auto","--fit","on","--parallel","1","--jinja","--cache-type-k","q8_0","--cache-type-v","q8_0","-c","65536","--n-predict","8192"]
  ```
- 参数核对：`-m` ✅、`--port 8090` ✅、`--alias` ✅、`--cache-type-k/v q8_0` ✅、`-c 65536` ✅、`--n-predict 8192` ✅。

修复前同一调用：`ok: false`，`error: "llama.cpp 需要模型文件才能起，插件不替你猜。已找到 C:/Users/Lyonl/AI/llamacpp/bin/llama-server.exe，在高级配置里填一条完整命令即可（例如：…）"` —— 即 P1 的真机复现。

### 6.3 候选路径移除变异验证

在 `%TEMP%` 临时副本中删除 `candidates()` 里的：
`joinPath(homeDir(), 'AI/llamacpp/bin/llama-server.exe'),`
后运行 `node test/launcher.mjs`：
- `MUTATION_EXIT=1`
- 失败：`Windows：便携包 bin 布局与自行编译的 build 输出都在 llama.cpp 候选里`
- `AssertionError: AI/llamacpp/bin/llama-server.exe 必须在候选表里：…`（候选清单中已无该路径）

说明：便携包候选被移除后，既有测试与新增的「每个受支持的 llama.cpp 布局」循环（首项即 `AI/llamacpp/bin`）都会失败，回归测试具备移除敏感性。

---

## 7. 未改动的观察项（超出本轮探测修复范围 / 仅列出）

1. **显式 `modelPath` 未做存在性校验：** `llamaCppAutoArgs` 收到显式路径就直接拼 `-m` 返回 `ok:true`；面板传入已被删除/移动的旧路径时，`planLaunch` 仍成功，随后才由启动/等待超时报错。改动会影响既有测试中对假 fs 的注入约定，本轮未动。
2. **`resolveCommand` 仅用 `existsSync` 判存在：** Windows 上若恰好存在一个名为 `llama-server.exe` 的目录会被当成可执行文件；概率极低，未动。
3. **`defaults.js` 的 `dshHomeDir()` 对 `DSH_HOME` 未展开 `~`：** 影响日志与 `light-inject.md` 路径，属注入/日志路径，不在本次可执行文件/模型探测范围，仅记录。
4. **LM Studio / vLLM 的本机候选路径未在真机验证：** 本机无对应安装，保持原候选，不做猜测性增补。
