/**
 * 「一键拉起」的离线单测。
 *
 * 这部分的价值全在边界上：找可执行文件、命令行切分、等到端口应答、超时文案。
 * 真起进程的部分靠注入 spawnImpl 抓参数，不在这台机器上留后台进程。
 */

import assert from 'node:assert/strict'

import {
  DEFAULT_KV_CACHE_TYPE,
  KNOWN_LAUNCHERS,
  LOAD_MODES,
  checkModelFit,
  dataDir,
  detectGpuBytes,
  envPathValue,
  homeDir,
  isProcessAlive,
  mergeEnv,
  normalizeLoadMode,
  planLaunch,
  portOfBaseURL,
  runDetached,
  splitCommand,
  stopProcess,
  waitForEndpoint,
  whichOnPath,
  workbuddyRoot,
  exeName,
  llamaCppAutoArgs,
  scanLocalModels,
  scanOllamaModels,
  ollamaModelFor,
  ollamaModelRoots,
  readGgufMeta,
  decorateWithGgufMeta,
  readGgufMagic,
  estimateKvBytes,
  shardInfo,
  totalShardBytes,
} from '../lib/launcher.js'

// PATH 在不同 shell 下键名不同（bash: PATH / PowerShell: Path），断言不能写死。
const isPathKey = (name) => /^path$/i.test(String(name))
const pathKeyOf = (env) => {
  const hit = Object.keys(env ?? {}).find(isPathKey)
  return hit === undefined ? undefined : env[hit]
}
const countPathKeys = (env) => Object.keys(env ?? {}).filter(isPathKey).length
const expectedPathValue = (env) => pathKeyOf(env)
const variantsOf = (env) => {
  const seen = new Map()
  let dup = 0
  for (const name of Object.keys(env ?? {})) {
    const slot = String(name).toUpperCase()
    if (seen.has(slot)) dup += 1
    seen.set(slot, name)
  }
  return dup
}
const expectedVariants = (env) => variantsOf(env)

let passed = 0
async function ok(name, fn) {
  try {
    await fn()
    passed += 1
    console.log('  ✓ ' + name)
  } catch (error) {
    console.error('  ✗ ' + name)
    throw error
  }
}

await ok('端口能从 baseURL 里读出来，含默认端口', async () => {
  assert.equal(portOfBaseURL('http://127.0.0.1:11434/v1'), 11434)
  assert.equal(portOfBaseURL('http://localhost:8090'), 8090)
  assert.equal(portOfBaseURL('http://localhost/v1'), 80)
  assert.equal(portOfBaseURL('https://example.com/v1'), 443)
  assert.equal(portOfBaseURL(''), 0)
  assert.equal(portOfBaseURL('nonsense'), 0)
})

await ok('命令行切分认双引号', async () => {
  assert.deepEqual(splitCommand('ollama serve'), ['ollama', 'serve'])
  assert.deepEqual(splitCommand('  ollama   serve  '), ['ollama', 'serve'])
  assert.deepEqual(splitCommand('"C:\\Program Files\\x\\a.exe" serve'), ['C:\\Program Files\\x\\a.exe', 'serve'])
  assert.deepEqual(splitCommand(''), [])
  // Windows 下反斜杠是路径分隔符，不能当转义符；双引号仍然是引号
  if (process.platform === 'win32') {
    assert.deepEqual(splitCommand('C:\\AI\\ollama.exe serve'), ['C:\\AI\\ollama.exe', 'serve'])
    assert.deepEqual(splitCommand('"C:\\my tools\\a.exe" -m x'), ['C:\\my tools\\a.exe', '-m', 'x'])
  } else {
    // POSIX 上单引号与反斜杠转义都常见，不认的话带空格的路会被切碎
    assert.deepEqual(splitCommand("'/opt/my tools/llama-server' -m x"), ['/opt/my tools/llama-server', '-m', 'x'])
    assert.deepEqual(splitCommand('/opt/my\\ tools/llama-server -m x'), ['/opt/my tools/llama-server', '-m', 'x'])
  }
})

await ok('whichOnPath 按扩展名补全', async () => {
  // Windows 上补 .exe/.cmd/.bat，其它平台只试裸名 —— 所以这里按平台放宽，
  // 否则这条断言在 Linux 的 CI 上必红（而逻辑本身是对的）。
  const seen = []
  const exists = (path) => {
    seen.push(path)
    return /ollama(\.exe)?$/.test(String(path))
  }
  const resolved = whichOnPath('ollama', exists)
  assert.match(String(resolved), /ollama(\.exe)?$/)
  assert.ok(seen.length >= 1)
  assert.equal(
    whichOnPath('nope', () => false),
    null,
  )
})

await ok('11434 找到 ollama 就给 serve 参数', async () => {
  // 只认名字，不管落在哪个目录：planLaunch 的候选里既有真实路径也有裸名，
  // 用「等于某个具体路径」的断言会把候选表变化当成失败。
  const plan = planLaunch({
    port: 11434,
    existsSync: (path) => /ollama(\.exe)?$/.test(String(path)),
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.id, 'ollama')
  assert.deepEqual(plan.args, ['serve'])
  assert.equal(plan.env.OLLAMA_HOST, '127.0.0.1:11434')
})

await ok('找不到可执行文件时说清找过哪些路径', async () => {
  const plan = planLaunch({ port: 11434, existsSync: () => false })
  assert.equal(plan.ok, false)
  assert.match(plan.error, /没找到 Ollama/)
  assert.ok(plan.tried.length >= 2)
})

await ok('装了 llama.cpp 但没给模型：报「要模型文件」并给出可抄的命令', async () => {
  // listDir 置空：这组只验证「装了但要模型」的文案，别去读真实的模型目录
  const plan = planLaunch({ port: 8090, existsSync: () => true, listDir: () => [] })
  assert.equal(plan.ok, false)
  assert.match(plan.error, /需要模型文件/)
  // 找到的可执行文件要出现在提示里，用户才能直接抄
  assert.match(plan.error, /llama-server/)
  assert.match(plan.error, /-m /)
  // 「没模型」也要说清找过哪些目录，别让人以为插件没扫盘
  assert.match(plan.error, /找过这些模型目录/)
})

await ok('没装 llama.cpp：报「没找到」并列出查过的地方', async () => {
  const plan = planLaunch({ port: 8090, existsSync: () => false, listDir: () => [] })
  assert.equal(plan.ok, false)
  assert.match(plan.error, /本机没找到 llama\.cpp/)
  assert.ok(Array.isArray(plan.tried) && plan.tried.length > 0, 'tried 应列出候选路径')
})

await ok('Windows：便携包 bin 布局与自行编译的 build 输出都在 llama.cpp 候选里', async () => {
  if (process.platform !== 'win32') return
  const llama = KNOWN_LAUNCHERS.find((item) => item.id === 'llamacpp')
  const list = llama.candidates({ exists: () => false, listDir: () => [] })
  const portable = list.find((item) => /\/AI\/llamacpp\/bin\/llama-server\.exe$/i.test(item))
  assert.ok(portable, 'AI/llamacpp/bin/llama-server.exe 必须在候选表里：' + list.join(', '))
  assert.ok(list.some((item) => /\/llama\.cpp\/build\/bin\/llama-server\.exe$/i.test(item)))
  assert.ok(list.some((item) => /\/AI\/llama\.cpp\/build\/bin\/Release\/llama-server\.exe$/i.test(item)))
  // 不用真机目录：只让便携包路径存在，planLaunch 必须认出它，而不是报「没找到」。
  const plan = planLaunch({ port: 8090, existsSync: (path) => path === portable, listDir: () => [] })
  assert.equal(plan.ok, false)
  assert.match(plan.error, /需要模型文件/)
  assert.ok(plan.tried.includes(portable))
  assert.doesNotMatch(plan.error, /没找到 llama\.cpp/)
})

await ok('Windows：每个受支持的 llama.cpp 布局单独存在时 planLaunch 都生成完整启动参数', async () => {
  if (process.platform !== 'win32') return
  const modelPath = 'C:/models/Heretic-v3-UD-IQ4_XS-00001-of-00002.gguf'
  const fullCaps = new Set([
    '--model', '--host', '--port', '--alias', '--n-gpu-layers', '--fit', '--parallel',
    '--jinja', '--cache-type-k', '--cache-type-v', '--load-mode', '-c', '--n-predict',
  ])
  const layouts = [
    // 便携解压包：根目录下的 bin，或直接摊在包根
    'AI/llamacpp/bin/llama-server.exe',
    'AI/llamacpp/llama-server.exe',
    // 源码编译：MSVC 的 build/bin/Release 与 build/bin
    'llama.cpp/build/bin/llama-server.exe',
    'llama.cpp/build/bin/Release/llama-server.exe',
    'AI/llama.cpp/build/bin/llama-server.exe',
    'AI/llama.cpp/build/bin/Release/llama-server.exe',
    'AI/llama.cpp/llama-server.exe',
  ].map((rel) => homeDir() + '/' + rel)
  layouts.push(dataDir() + '/llama.cpp/llama-server.exe')
  const llama = KNOWN_LAUNCHERS.find((item) => item.id === 'llamacpp')
  const listed = llama.candidates({ exists: () => false, listDir: () => [] })
  for (const bin of layouts) {
    assert.ok(
      listed.some((item) => item.toLowerCase() === bin.toLowerCase()),
      '候选表缺少布局路径：' + bin,
    )
    // 只让这一个二进制存在：去掉候选表里的对应项，这条断言就会失败。
    const plan = planLaunch({
      port: 8090,
      modelPath,
      caps: fullCaps,
      existsSync: (target) => target === bin,
      listDir: () => [],
    })
    assert.equal(plan.ok, true, bin + ' 没被识别：' + String(plan.error ?? ''))
    assert.equal(plan.command, bin)
    assert.equal(plan.source, 'discovered')
    assert.equal(plan.args[plan.args.indexOf('-m') + 1], modelPath)
    assert.equal(plan.args[plan.args.indexOf('--port') + 1], '8090')
    assert.equal(plan.args[plan.args.indexOf('--alias') + 1], 'Heretic-v3-UD-IQ4_XS-00001-of-00002')
    assert.equal(plan.args[plan.args.indexOf('--cache-type-k') + 1], 'q8_0')
    assert.equal(plan.args[plan.args.indexOf('--cache-type-v') + 1], 'q8_0')
    assert.equal(plan.args[plan.args.indexOf('-c') + 1], '65536')
    assert.equal(plan.args[plan.args.indexOf('--n-predict') + 1], '8192')
  }
})

await ok('找不到的文案说明「不等于没装」，并带环境变量覆盖与完整已查清单', async () => {
  const plan = planLaunch({ port: 8090, existsSync: () => false, listDir: () => [] })
  assert.equal(plan.ok, false)
  assert.match(plan.error, /不等于没装/)
  assert.match(plan.error, /LLAMA_SERVER_BIN/)
  assert.match(plan.error, /已查：/)
  assert.ok(Array.isArray(plan.tried) && plan.tried.length >= 2)
})

await ok('不认识的端口给出可执行的下一步', async () => {
  const plan = planLaunch({ port: 9999, existsSync: () => true })
  assert.equal(plan.ok, false)
  assert.match(plan.error, /9999/)
  assert.match(plan.error, /启动命令/)
})

await ok('自定义命令优先于自动探测', async () => {
  const plan = planLaunch({
    port: 9999,
    customCommand: '"C:\\Program Files\\ollama\\ollama.exe" serve --verbose',
    existsSync: () => false,
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.source, 'custom')
  assert.equal(plan.command, 'C:\\Program Files\\ollama\\ollama.exe')
  assert.deepEqual(plan.args, ['serve', '--verbose'])
})

await ok('runDetached 传参与环境正确且不等待退出', async () => {
  let captured = null
  const spawnImpl = (command, args, options) => {
    captured = { command, args, options }
    return { pid: 4242, unref() {} }
  }
  // runDetached 现在是 async：spawn 的失败是异步 'error' 事件，必须等它落定，
  // 否则未捕获的 'error' 会打死宿主（v0.5.6 及以前就是这个 bug）。
  const result = await runDetached({
    command: 'C:/fake/ollama.exe',
    args: ['serve'],
    env: { OLLAMA_HOST: '127.0.0.1:11434' },
    spawnImpl,
  })
  assert.equal(result.ok, true)
  assert.equal(result.pid, 4242)
  assert.equal(captured.options.detached, true)
  assert.equal(captured.options.stdio, 'ignore')
  assert.equal(captured.options.env.OLLAMA_HOST, '127.0.0.1:11434')
  // 必须继承宿主环境，否则新进程找不到 PATH。
  // 键名大小写不敏感：bash 给的是 PATH，PowerShell 给的是 Path。
  assert.equal(pathKeyOf(captured.options.env), expectedPathValue(process.env), '宿主 PATH 没传下去')
  // 而且只能有一个 PATH 键 —— 双键会让 Node 在 Windows 上认错那个，子进程直接 ENOENT。
  assert.equal(countPathKeys(captured.options.env), 1, 'PATH 出现大小写变体双键')
  // 宿主环境自己可能带大小写重复的键（本机 2026-12-25 实测：NO_PROXY/no_proxy 等三对），
  // mergeEnv 的职责就是收敛成一个；子进程里不该再有任何大小写变体双键。
  assert.equal(variantsOf(captured.options.env), 0, '子进程环境里有大小写变体双键')
})

await ok('mergeEnv：大小写变体只留后写的那个', async () => {
  const merged = mergeEnv({ Path: 'a', HOME: '/h', PAGER: 'cat' }, { PATH: 'b', pager: 'less' })
  assert.equal(countPathKeys(merged), 1)
  assert.equal(pathKeyOf(merged), 'b', '后写的 PATH 应该覆盖先写的 Path')
  assert.equal(merged.HOME, '/h')
  // 大小写不敏感覆盖：先写的 PAGER 被后写的 pager 顶掉
  assert.equal(merged.pager, 'less')
  assert.equal(merged.PAGER, undefined)
  assert.equal(variantsOf(merged), 0, '不该出现任何大小写变体双键')
})

await ok('mergeEnv：extra 里的 undefined 不覆盖已有值', async () => {
  const merged = mergeEnv({ PATH: 'keep' }, { PATH: undefined })
  assert.equal(pathKeyOf(merged), 'keep')
})

await ok('spawn 抛错时不装作成功', async () => {
  const result = await runDetached({
    command: 'nope',
    spawnImpl: () => {
      throw new Error('ENOENT')
    },
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /ENOENT/)
})

await ok('spawn 异步 error 事件被抓到（不再打死宿主）', async () => {
  const { EventEmitter } = await import('node:events')
  const child = Object.assign(new EventEmitter(), { pid: undefined, unref() {} })
  const result = await runDetached({
    command: 'missing-binary',
    spawnImpl: () => {
      // Node 真实的 spawn 就是这样：命令找不到时同步返回 child，
      // 在下一个 tick 才 emit('error')。同步 try/catch 抓不到。
      setTimeout(() => child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })), 5)
      return child
    },
  })
  assert.equal(result.ok, false, '没拿到 pid 就不该报成功')
  assert.match(result.error, /ENOENT/)
})

// [L3-2026-11-26] .cmd / .bat 只能经 cmd.exe 启动，而 cmd.exe 起得来不代表脚本跑得起来。
// 这两条守的是「别把 cmd.exe 的 pid 当成后端起来了」。
await ok('shell 模式下脚本不存在就不启动（不再报假 pid）', async () => {
  let spawned = 0
  const result = await runDetached({
    command: 'C:/tools/llama-server.cmd',
    args: ['--port', '8080'],
    platform: 'win32',
    exists: () => false,
    spawnImpl: () => {
      spawned += 1
      return { pid: 40424, unref() {} }
    },
  })
  assert.equal(result.ok, false, '脚本不存在还报成功，面板就会显示一个连不上的后端')
  assert.match(result.error, /不存在/)
  assert.equal(spawned, 0, '压根不该 spawn，cmd.exe 会起得来然后立刻退出')
})

await ok('shell 模式下 cmd.exe 起来了也不算成功', async () => {
  // 脚本存在，但 spawn 只给了 cmd.exe 的 pid、没有任何事件 —— 旧代码在 setImmediate
  // 里看到 pid > 0 就 return ok:true，用户拿到的 pid 是 cmd.exe 的，脚本本身早退了。
  // 兜底计时器是 unref 的（不能让插件因为等它而活着），所以测试里得自己撑住事件循环，
  // 否则进程在计时器跑之前就退了，await 永远不落定。
  const keepAlive = setTimeout(() => {}, 3_000)
  try {
    const result = await runDetached({
      command: 'C:/tools/llama-server.cmd',
      args: ['--port', '8080'],
      platform: 'win32',
      exists: () => true,
      spawnImpl: () => ({ pid: 40424, unref() {} }),
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /2000ms|没 ready/)
  } finally {
    clearTimeout(keepAlive)
  }
})

await ok('waitForEndpoint 等到应答就返回耗时', async () => {
  let clock = 0
  let calls = 0
  const result = await waitForEndpoint({
    probe: async () => {
      calls += 1
      return calls >= 3 ? { ok: true, models: [{ id: 'qwen3:8b' }] } : { ok: false, error: '连不上' }
    },
    sleep: async (ms) => {
      clock += ms
    },
    now: () => clock,
    timeoutMs: 5000,
    intervalMs: 500,
  })
  assert.equal(result.ok, true)
  assert.equal(result.attempts, 3)
  // 第 3 次探测命中时只睡过两次，耗时就是 2 × interval
  assert.equal(result.ms, 1000)
  assert.equal(result.models[0].id, 'qwen3:8b')
})

await ok('waitForEndpoint 超时带上最后一次错误', async () => {
  let clock = 0
  const result = await waitForEndpoint({
    probe: async () => ({ ok: false, error: 'ECONNREFUSED' }),
    sleep: async (ms) => {
      clock += ms
    },
    now: () => clock,
    timeoutMs: 2000,
    intervalMs: 500,
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /等了 2 秒/)
  assert.match(result.error, /ECONNREFUSED/)
})

await ok('认得出 WorkBuddy 里那套 llama.cpp + gguf', async () => {
  const root = workbuddyRoot()
  const bin = root + '/bin/b11012/' + exeName('llama-server')
  const auto = llamaCppAutoArgs({
    listDir: (dir) => {
      if (dir === root + '/bin') return ['b11012']
      if (dir === root + '/files') return ['local_model.gguf', 'local_model.mmproj.gguf']
      return []
    },
    exists: (p) => p === bin,
    port: 8090,
    ctx: 65536,
  })
  assert.equal(auto.ok, true)
  assert.match(auto.model, /local_model.gguf$/)
  // 视觉投影不能当主模型
  assert.equal(auto.args.includes('local_model.mmproj.gguf'), false)
  assert.ok(auto.args.includes('-m') && auto.args.includes('--jinja'))
  assert.equal(auto.args[auto.args.indexOf('-c') + 1], '65536')
})

await ok('发现组件齐全时直接拼出可跑的命令，不要用户手抄', async () => {
  const root = workbuddyRoot()
  const bin = root + '/bin/b11012/' + exeName('llama-server')
  const plan = planLaunch({
    port: 8090,
    alias: 'qwen35moe-local',
    listDir: (dir) => {
      if (dir === root + '/bin') return ['b11012']
      if (dir === root + '/files') return ['local_model.gguf']
      return []
    },
    existsSync: (p) => p === bin,
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.source, 'discovered')
  assert.equal(plan.command, bin)
  assert.equal(plan.args[plan.args.indexOf('--alias') + 1], 'qwen35moe-local')
})

await ok('确实没有模型文件时才回「不替你猜」', async () => {
  const root = workbuddyRoot()
  const bin = root + '/bin/b11012/' + exeName('llama-server')
  const plan = planLaunch({
    port: 8090,
    listDir: (dir) => (dir === root + '/bin' ? ['b11012'] : []),
    existsSync: (p) => p === bin,
  })
  assert.equal(plan.ok, false)
  assert.match(plan.error, /需要模型文件/)
})

// [L8-2026-11-26] build 目录里同时躺着 b9999 和 b11012 时必须挑新的那个。
// 原来是无比较器的 sort()（按 UTF-16 码位），'b9999' > 'b11012' —— 用户升级了
// 二进制，插件却还在用旧的起服务，版本越新越选不中，且完全不报错。
await ok('WorkBuddy 有多个 build 时按数值挑最新，不是按字典序', async () => {
  const root = workbuddyRoot()
  const newer = root + '/bin/b11012/' + exeName('llama-server')
  const older = root + '/bin/b9999/' + exeName('llama-server')
  const plan = planLaunch({
    port: 8090,
    listDir: (dir) => {
      if (dir === root + '/bin') return ['b9999', 'b11012']
      if (dir === root + '/files') return ['local_model.gguf']
      return []
    },
    // 两个 build 的二进制都在，只有「挑哪个」能决定结果
    existsSync: (p) => p === newer || p === older,
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.command, newer)
  // 顺带把反方向也钉住：只留旧的就得挑旧的，不能因为「没有新的」就报找不到
  const onlyOld = planLaunch({
    port: 8090,
    listDir: (dir) => {
      if (dir === root + '/bin') return ['b9999']
      if (dir === root + '/files') return ['local_model.gguf']
      return []
    },
    existsSync: (p) => p === older,
  })
  assert.equal(onlyOld.ok, true)
  assert.equal(onlyOld.command, older)
})

await ok('扫本机 gguf：跳过 mmproj、按大小降序', async () => {
  const tree = {
    '/m': ['big.gguf', 'small.gguf', 'vision.mmproj.gguf'],
  }
  const list = scanLocalModels({
    dirs: ['/m'],
    depth: 1,
    exists: (p) => p === '/m' || tree[p] !== undefined || p.endsWith('.gguf'),
    listDir: (dir) => tree[dir] ?? [],
    statSize: (p) => (p.includes('big') ? 900 : p.includes('small') ? 100 : 50),
  })
  assert.equal(list.length, 3)
  assert.equal(list[0].name, 'big.gguf')
  assert.equal(list[1].name, 'small.gguf')
  assert.equal(list.find((item) => item.name === 'vision.mmproj.gguf').mmproj, true)
})

await ok('扫本机 gguf：mmproj-BF16.gguf 这种官方投影命名，不读元数据也标为 mmproj', async () => {
  const tree = { '/mm': ['mmproj-BF16.gguf', 'main.gguf'] }
  const list = scanLocalModels({
    dirs: ['/mm'],
    depth: 1,
    ggufMeta: false,
    exists: (target) => target === '/mm' || tree[target] !== undefined,
    listDir: (dir) => tree[dir] ?? [],
    statIsDir: (target) => tree[target] !== undefined,
    statSize: (target) => (target.includes('main') ? 900 : 100),
  })
  assert.equal(list.find((item) => item.name === 'mmproj-BF16.gguf')?.mmproj, true)
  assert.equal(list.find((item) => item.name === 'main.gguf')?.mmproj, false)
})

await ok('扫本机 gguf：指定 modelPath 就用它，不再去目录里猜', async () => {
  const auto = llamaCppAutoArgs({
    modelPath: 'D:/models/other-qwen.gguf',
    listDir: () => ['local_model.gguf'],
    port: 8091,
    ctx: 8192,
  })
  assert.equal(auto.ok, true)
  assert.equal(auto.model, 'D:/models/other-qwen.gguf')
  assert.equal(auto.args[auto.args.indexOf('--port') + 1], '8091')
  assert.equal(auto.args[auto.args.indexOf('--alias') + 1], 'other-qwen')
})

await ok('扫本机 gguf：目录里只有 mmproj 时算没有模型', async () => {
  const auto = llamaCppAutoArgs({
    listDir: () => ['local_model.mmproj.gguf'],
  })
  assert.equal(auto.ok, false)
  assert.equal(auto.reason, 'no-model')
})

await ok('自选端口 + 指定 gguf：端口按用户填的走，报回来的也是它', async () => {
  // CI 上没有 WorkBuddy 的 llama.cpp，所以把「磁盘上有什么」整段注入进来。
  // 这条用例要验的是端口与别名的传递，不是这台机器装没装。
  const plan = planLaunch({
    port: 8095,
    modelPath: 'C:/models/local_model.gguf',
    ctx: 65536,
    // 断言的是端口/别名传递，不是这台机器装没装；可执行文件名要按平台生成，
    // 否则非 Windows 上 exeName() 不带 .exe，注入的假文件系统一个都匹配不上。
    existsSync: (target) => String(target).endsWith(exeName('llama-server')) || /^[A-Za-z]:\//.test(target),
    listDir: (dir) => (/\/bin$/.test(dir) ? ['b11012'] : []),
  })
  assert.equal(plan.ok, true, plan.error)
  assert.equal(plan.port, 8095)
  assert.equal(plan.args[plan.args.indexOf('--port') + 1], '8095')
  assert.equal(plan.args[plan.args.indexOf('--alias') + 1], 'local_model')
})

await ok('launcher 表里端口不重复', async () => {
  const ports = KNOWN_LAUNCHERS.map((item) => item.port)
  assert.equal(new Set(ports).size, ports.length)
})

// ── 资源预检（17GB 事故的补丁） ──────────────────────────────────────────

const GIB = 1024 * 1024 * 1024

await ok('显存 + 内存都装不下 → risky（唯一的硬拦）', async () => {
  // 30GB 模型、16GB 内存、8GB 显存：哪边都接不住
  const fit = checkModelFit({ sizeBytes: 30 * GIB, totalMemBytes: 16 * GIB, freeMemBytes: 8 * GIB, gpuBytes: 8 * GIB })
  assert.equal(fit.level, 'risky')
  assert.match(fit.label, /都装不下/)
})

await ok('显存挑大梁、内存只接零头 → ok（v0.4.0 在这里误判成 risky）', async () => {
  // 这台机器的真实数：16.9GB gguf、16.37GB 可见内存、14.5GB 显存
  // 显存外只剩 2.4GB，预算 14.37GB → ratio 0.17
  const fit = checkModelFit({
    sizeBytes: 16954484384,
    totalMemBytes: Math.round(16.37 * GIB),
    freeMemBytes: Math.round(1.2 * GIB),
    gpuBytes: Math.round(14.5 * GIB),
  })
  assert.equal(fit.level, 'ok', fit.label)
  assert.ok(fit.ratio < 0.5, 'ratio=' + fit.ratio)
  assert.ok(fit.hostBytes < 4 * GIB, 'hostBytes=' + fit.hostBytes)
})

await ok('显存外的部分超过内存预算 → warn（mmap 能跑，只是开头慢）', async () => {
  // 22GB 模型、8GB 显存 → 显存外 14GB，预算 14GB → ratio 1.0；总量 22 < 16+8=24 还能塞下
  const fit = checkModelFit({ sizeBytes: 22 * GIB, totalMemBytes: 16 * GIB, freeMemBytes: 8 * GIB, gpuBytes: 8 * GIB })
  assert.equal(fit.level, 'warn', fit.label)
  assert.match(fit.label, /mmap|慢/)
})

await ok('同样装不下，但用了 load-mode=none → risky（真吃 RAM）', async () => {
  // 17GB 模型、2GB 显存 → 显存外 15GB，预算 14GB → ratio 1.07；总量 17 < 16+2=18 能塞下
  const shared = { sizeBytes: 17 * GIB, totalMemBytes: 16 * GIB, freeMemBytes: 8 * GIB, gpuBytes: 2 * GIB }
  const mmap = checkModelFit({ ...shared, loadMode: 'mmap' })
  const anon = checkModelFit({ ...shared, loadMode: 'none' })
  assert.equal(mmap.level, 'warn', 'mmap 只是慢：' + mmap.label)
  assert.equal(anon.level, 'risky', '匿名内存会换页：' + anon.label)
  assert.match(anon.label, /none|mmap/)
})

await ok('小模型 → ok', async () => {
  const fit = checkModelFit({ sizeBytes: 2 * GIB, totalMemBytes: 32 * GIB, freeMemBytes: 20 * GIB, gpuBytes: 16 * GIB })
  assert.equal(fit.level, 'ok')
})

await ok('拿不到体积 → unknown，不假装通过也不假装危险', async () => {
  for (const value of [undefined, 0, -1, Number.NaN, 'x']) {
    const fit = checkModelFit({ sizeBytes: value, totalMemBytes: 16 * GIB })
    assert.equal(fit.level, 'unknown', String(value))
    assert.equal(fit.ratio, 0)
  }
})

await ok('分片名认得出来，非分片回 null', async () => {
  assert.deepEqual(shardInfo('Qwen3-32B-Q4_K_M-00002-of-00004.gguf'), {
    base: 'Qwen3-32B-Q4_K_M',
    index: 2,
    count: 4,
  })
  for (const name of ['a.gguf', 'a-00001-of-00001.gguf', 'a-00002-of-00001.gguf', 'a-00000-of-00002.gguf', 'a-1-of-2.gguf', '']) {
    assert.equal(shardInfo(name), null, name)
  }
})

await ok('分片总体积是全部之和，不是主分片那一片', async () => {
  const sizes = {
    '/m/Q-00001-of-00004.gguf': 4 * GIB,
    '/m/Q-00002-of-00004.gguf': 4 * GIB,
    '/m/Q-00003-of-00004.gguf': 4 * GIB,
    '/m/Q-00004-of-00004.gguf': 4 * GIB,
    '/m/Q-00005-of-00005.gguf': 1 * GIB,
    '/m/other.gguf': 2 * GIB,
  }
  const io = { listDir: (dir) => Object.keys(sizes).map((p) => p.slice(dir.length + 1)), statSize: (p) => sizes[p] ?? 0 }
  assert.equal(totalShardBytes('/m/Q-00001-of-00004.gguf', io), 16 * GIB)
  // 另一组分片、另一个文件都不能混进来
  assert.equal(totalShardBytes('/m/Q-00005-of-00005.gguf', io), 1 * GIB)
  assert.equal(totalShardBytes('/m/other.gguf', io), 2 * GIB)
  // 目录读不成（列表为空）时退回主分片自己的大小，不能报 0
  assert.equal(totalShardBytes('/m/Q-00001-of-00004.gguf', { listDir: () => [], statSize: (p) => sizes[p] ?? 0 }), 4 * GIB)
})

await ok('目录里只留第一片，体积按全量算（否则面板上 4 条同名各 4GB）', async () => {
  const files = {
    '/m/Q-00001-of-00004.gguf': 100,
    '/m/Q-00002-of-00004.gguf': 100,
    '/m/Q-00003-of-00004.gguf': 100,
    '/m/Q-00004-of-00004.gguf': 100,
  }
  const list = scanLocalModels({
    dirs: ['/m'],
    depth: 1,
    ggufMeta: false,
    statSize: (p) => files[p] ?? 0,
    listDir: (dir) => Object.keys(files).map((p) => p.slice(dir.length + 1)),
    statIsDir: () => false,
    exists: () => true,
  })
  assert.equal(list.length, 1, JSON.stringify(list.map((i) => i.name)))
  assert.equal(list[0].name, 'Q-00001-of-00004.gguf')
  assert.equal(list[0].sizeBytes, 400)
  assert.equal(list[0].shardCount, 4)
})

await ok('KV cache：维度齐才算，缺一个就回 0（不瞎猜）', async () => {
  // 32 层、hidden 4096、32 个 Q 头、8 个 KV 头（GQA）、上下文 8192：
  // 2 * 32 * 8192 * (4096/32*8) * 2 字节 = 2 * 32 * 8192 * 1024 * 2 = 1073741824
  const full = { blockCount: 32, embeddingLength: 4096, headCount: 32, headCountKv: 8, contextTokens: 8192 }
  assert.equal(estimateKvBytes(full), 1073741824)
  // 没有 KV 头数时按 Q 头数算（等于高估 4 倍），所以调用方要优先传 headCountKv
  assert.equal(estimateKvBytes({ ...full, headCountKv: 0 }), 4 * 1073741824)
  for (const key of ['blockCount', 'embeddingLength', 'headCount', 'contextTokens']) {
    assert.equal(estimateKvBytes({ ...full, [key]: 0 }), 0, key)
    assert.equal(estimateKvBytes({ ...full, [key]: undefined }), 0, key)
  }
  assert.equal(estimateKvBytes({}), 0)
})

// [D1-2026-11-26] 预检必须按「实际下发的 KV 类型」算，不能一律按 f16。
// 这台机器的 35B：64 层 / hidden 5120 / 40 Q 头 / 8 KV 头 / 65536 上下文。
// 按 f16 是 16384 MiB，按 q8_0 是 8704 MiB —— 差 1.88×，足够把一个装得下的模型
// 拦在「确认要起」前面。
await ok('KV cache：给了 cacheTypeK/V 就按它算，不再一律按 f16 高估', async () => {
  const shape = { blockCount: 64, embeddingLength: 5120, headCount: 40, headCountKv: 8, contextTokens: 65536 }
  const f16 = estimateKvBytes(shape)
  assert.equal(f16, 17179869184)
  const q8 = estimateKvBytes({ ...shape, cacheTypeK: 'q8_0', cacheTypeV: 'q8_0' })
  assert.equal(q8, 9126805504)
  assert.ok(q8 < f16, 'q8_0 必须比 f16 小')
  // 乱填的类型不认，退回 f16 —— 宁可高估也不猜。
  assert.equal(estimateKvBytes({ ...shape, cacheTypeK: 'q3_k', cacheTypeV: 'q3_k' }), f16)
})

await ok('KV cache：只给一侧类型时，另一侧按 f16 补，不跟着一起压缩', async () => {
  // 引擎默认 V 是 f16；K 给了 q8_0 却把 V 也当 q8_0 算，就是低估 ——
  // 低估会让用户以为装得下，起的时候才 OOM。
  const shape = { blockCount: 1, embeddingLength: 32, headCount: 1, headCountKv: 1, contextTokens: 1024 }
  const onlyK = estimateKvBytes({ ...shape, cacheTypeK: 'q8_0' })
  const f16 = estimateKvBytes(shape)
  assert.ok(onlyK > f16 * 0.5, '不能把没见过的那侧也按 q8_0 算：' + onlyK)
  assert.ok(onlyK < f16, 'K 侧压了就得比全 f16 小：' + onlyK)
  // (34/32 + 2) / 2 = 1.53125 字节/元素
  assert.equal(onlyK, Math.round((f16 / 2) * ((34 / 32 + 2) / 2)))
})

await ok('默认 KV 类型常量与实际下发的参数同源', async () => {
  // D1 的根：值只活在 llamaCppAutoArgs 里，面板预检拿不到。现在两处引用同一个常量。
  const plan = llamaCppAutoArgs({ modelPath: 'C:/m/a.gguf', exists: () => true, caps: new Set(['--fit', '--cache-type-k']) })
  assert.equal(plan.ok, true, plan.error)
  assert.equal(plan.cacheType, DEFAULT_KV_CACHE_TYPE)
  const at = plan.args.indexOf('--cache-type-k')
  assert.ok(at >= 0, '现代引擎要下发 --cache-type-k')
  assert.equal(plan.args[at + 1], DEFAULT_KV_CACHE_TYPE)
})

await ok('KV cache 计入预检：同一份权重，加上 KV 就从 ok 变 warn', async () => {
  const base = { sizeBytes: 8 * GIB, totalMemBytes: 16 * GIB, freeMemBytes: 12 * GIB, gpuBytes: 0 }
  const plain = checkModelFit(base)
  const withKv = checkModelFit({ ...base, kvBytes: 8 * GIB })
  assert.equal(plain.level, 'ok', plain.label)
  assert.equal(withKv.level, 'warn', withKv.label)
  assert.match(withKv.label, /KV cache/)
  assert.equal(withKv.kvBytes, 8 * GIB)
  assert.equal(withKv.footprint, 16 * GIB)
})

await ok('--load-mode 只在显式指定时拼进参数（b11012 不认 --no-mmap）', async () => {
  const plain = llamaCppAutoArgs({ modelPath: 'D:/m/a.gguf', listDir: () => [], port: 8090 })
  assert.equal(plain.args.includes('--load-mode'), false, '默认交给引擎自己决定（auto）')
  assert.equal(plain.args.includes('--no-mmap'), false, 'b11012 会报 invalid argument，绝不能出现')
  const paged = llamaCppAutoArgs({ modelPath: 'D:/m/a.gguf', listDir: () => [], port: 8090, loadMode: 'none' })
  assert.equal(paged.args.includes('--no-mmap'), false, '--no-mmap 不是合法参数')
  assert.equal(paged.args[paged.args.indexOf('--load-mode') + 1], 'none')
  assert.equal(paged.loadMode, 'none')
})

await ok('normalizeLoadMode 只认白名单里的五个值', async () => {
  assert.equal(normalizeLoadMode('MMAP'), 'mmap')
  assert.equal(normalizeLoadMode('  Mmap+Mlock '), 'mmap+mlock')
  assert.equal(normalizeLoadMode('auto'), 'auto')
  assert.equal(normalizeLoadMode('nope'), '')
  assert.equal(normalizeLoadMode(undefined), '')
  assert.equal(normalizeLoadMode(null), '')
  for (const mode of LOAD_MODES) assert.equal(normalizeLoadMode(mode), mode, mode)
})

await ok('detectGpuBytes：从 nvidia-smi 读总量，拿不到就退化成 0', async () => {
  const calls = []
  const fakeExec = (command, args) => {
    calls.push([command, ...args].join(' '))
    return '14848\n'
  }
  assert.equal(detectGpuBytes(fakeExec), 14848 * 1024 * 1024)
  assert.match(calls[0] ?? '', /memory.total/)

  // 没装 nvidia-smi、或者驱动不报 —— 不能抛，只能返回 0 让预检退化成「不算显存」
  assert.equal(detectGpuBytes(() => { throw new Error('ENOENT') }), 0)
  assert.equal(detectGpuBytes(() => ''), 0)
  assert.equal(detectGpuBytes(() => '[N/A]\n'), 0)
  assert.equal(detectGpuBytes(() => '   \n'), 0)
})

await ok('planLaunch 把 loadMode 透传到参数里', async () => {
  const plan = planLaunch({
    port: 8095,
    modelPath: 'C:/m/big.gguf',
    loadMode: 'none',
    // 断言的是端口/别名传递，不是这台机器装没装；可执行文件名要按平台生成，
    // 否则非 Windows 上 exeName() 不带 .exe，注入的假文件系统一个都匹配不上。
    existsSync: (target) => String(target).endsWith(exeName('llama-server')) || /^[A-Za-z]:\//.test(target),
    listDir: (dir) => (/\/bin$/.test(dir) ? ['b11012'] : []),
  })
  assert.equal(plan.ok, true, plan.error)
  assert.equal(plan.args.includes('--no-mmap'), false, '任何情况下都不能拼 --no-mmap')
  assert.equal(plan.args[plan.args.indexOf('--load-mode') + 1], 'none')
})

await ok('noMmap 作为兼容入口，转成 --load-mode none', async () => {
  const plan = planLaunch({
    port: 8095,
    modelPath: 'C:/m/big.gguf',
    noMmap: true,
    // 断言的是端口/别名传递，不是这台机器装没装；可执行文件名要按平台生成，
    // 否则非 Windows 上 exeName() 不带 .exe，注入的假文件系统一个都匹配不上。
    existsSync: (target) => String(target).endsWith(exeName('llama-server')) || /^[A-Za-z]:\//.test(target),
    listDir: (dir) => (/\/bin$/.test(dir) ? ['b11012'] : []),
  })
  assert.equal(plan.ok, true, plan.error)
  assert.equal(plan.args.includes('--no-mmap'), false, 'v0.4.1：--no-mmap 是非法参数，转成 --load-mode none')
  assert.equal(plan.args[plan.args.indexOf('--load-mode') + 1], 'none')
})

// ── 停进程（只能起不能停的补丁） ────────────────────────────────────────

const fakeProc = (options = {}) => {
  let alive = options.alive !== false
  const signals = []
  const kill = (pid, signal) => {
    if (!alive) {
      const error = new Error('no such process')
      error.code = 'ESRCH'
      throw error
    }
    signals.push(signal)
    // 默认 SIGTERM 就干净退出；diesOn 可以指定只有 SIGKILL 才死
    if (signal === 'SIGTERM' && options.diesOn === 'SIGKILL') return
    alive = false
  }
  return {
    kill,
    signals,
    isAlive: () => alive,
    setAlive: (value) => {
      alive = value
    },
  }
}
const noSleep = async () => {}

await ok('stopProcess：SIGTERM 能收尾就只发一次', async () => {
  const proc = fakeProc()
  const result = await stopProcess({
    pid: 100,
    kill: proc.kill,
    alive: proc.isAlive,
    sleep: noSleep,
  })
  assert.equal(result.ok, true)
  assert.equal(result.signal, 'SIGTERM')
  assert.deepEqual(proc.signals, ['SIGTERM'])
})

await ok('stopProcess：赖着不走就补 SIGKILL', async () => {
  const proc = fakeProc({ diesOn: 'SIGKILL' })
  const result = await stopProcess({
    pid: 101,
    kill: proc.kill,
    alive: proc.isAlive,
    sleep: noSleep,
    waitMs: 300,
  })
  assert.equal(result.ok, true)
  assert.equal(result.signal, 'SIGKILL')
  assert.deepEqual(proc.signals, ['SIGTERM', 'SIGKILL'])
})

await ok('stopProcess：本来就没了算成功（幂等）', async () => {
  const proc = fakeProc({ alive: false })
  const result = await stopProcess({ pid: 102, kill: proc.kill, alive: proc.isAlive, sleep: noSleep })
  assert.equal(result.ok, true)
  assert.equal(result.already, true)
  assert.deepEqual(proc.signals, [])
})

await ok('stopProcess：没有 pid 就直说', async () => {
  for (const value of [0, -1, undefined, 'x']) {
    const result = await stopProcess({ pid: value })
    assert.equal(result.ok, false)
    assert.match(result.error, /没有可停的 pid/)
  }
})

await ok('stopProcess：杀完还活着就报失败，不谎报成功', async () => {
  const proc = fakeProc()
  const result = await stopProcess({
    pid: 103,
    kill: proc.kill,
    alive: () => true,
    sleep: noSleep,
    waitMs: 150,
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /还在/)
})

// [L1-2026-11-26] Windows 的 taskkill 分支以前一条测试都没有 —— 它只在真 Windows 上
// 跑，而 CI 是 Linux，于是「不带 /F 必然失败 + 失败就 return」这个 P0 组合一路活到发版。
// 这里用注入的 platform + execFileImpl 把整条路径搬到进程内。

// 造一个假的 taskkill：按调用次序返回预设的 (code, stdout, stderr)，并记录参数。
const fakeTaskkill = (steps, onCall) => {
  const calls = []
  const exec = (file, args, options, callback) => {
    calls.push({ file, args: [...args] })
    const step = steps[calls.length - 1] ?? {}
    if (typeof onCall === 'function') onCall(calls.length, args)
    // execFile 的回调约定：成功时 error 是 null（退出码 0 不算 error）。
    if (step.code === undefined || step.code === null || step.code === 0) {
      setImmediate(() => callback(null, step.stdout ?? '', step.stderr ?? ''))
      return
    }
    const error = new Error(step.message ?? 'taskkill failed')
    error.code = step.code
    setImmediate(() => callback(error, step.stdout ?? '', step.stderr ?? ''))
  }
  return { calls, exec }
}

// taskkill 的输出走系统代码页（中文 Windows 是 GBK），Node 按 UTF-8 解码后全是 U+FFFD。
// 用真实的乱码样本，别用编的中文，否则测不出「文本不可信」这条分支。
const GBK_GARBLED = '\uFFFD\uFFFD\uFFFD\uFFFD PID 4242 \uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD'

await ok('stopProcess（Windows）：taskkill 一律带 /F，第一刀失败也要补 SIGKILL', async () => {
  let aliveFlag = true
  const taskkill = fakeTaskkill(
    // 第 1 刀：真机上不带 /F 就是这个结果（exit 255 + 乱码）；这里连 /F 都失败一次，
    // 用来确认「失败不等于结束」。
    [{ code: 255, stderr: GBK_GARBLED }, { code: 0, stdout: 'SUCCESS' }],
    (round, args) => {
      if (args.includes('/F') && round === 2) aliveFlag = false
    },
  )
  const result = await stopProcess({
    pid: 4242,
    platform: 'win32',
    execFileImpl: taskkill.exec,
    alive: () => aliveFlag,
    sleep: noSleep,
    waitMs: 150,
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.signal, 'SIGKILL')
  assert.equal(taskkill.calls.length, 2, '第一刀失败后必须继续补第二刀')
  for (const call of taskkill.calls) {
    assert.equal(call.file, 'taskkill')
    assert.ok(call.args.includes('/F'), '每一刀都要带 /F：不带 /F 的 taskkill 杀不掉 console 子进程')
    assert.ok(call.args.includes('/T'), '要连进程树一起杀')
  }
})

await ok('stopProcess（Windows）：taskkill 退出码 128 当「进程已经没了」', async () => {
  // 128 = 没有找到进程（本机 win-arm64 实测）。原来只靠 /没有找到/ 匹配 stderr，
  // 而中文 Windows 的 stderr 全是 U+FFFD，这条永远不命中 → 已消失被当成失败。
  const taskkill = fakeTaskkill([{ code: 128, stderr: GBK_GARBLED }])
  const result = await stopProcess({
    pid: 4243,
    platform: 'win32',
    execFileImpl: taskkill.exec,
    alive: () => false,
    sleep: noSleep,
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.already, true)
})

await ok('stopProcess（Windows）：taskkill 真失败时报退出码，不把乱码原文丢给用户', async () => {
  const taskkill = fakeTaskkill([{ code: 255, stderr: GBK_GARBLED }, { code: 255, stderr: GBK_GARBLED }])
  const result = await stopProcess({
    pid: 4244,
    platform: 'win32',
    execFileImpl: taskkill.exec,
    alive: () => true,
    sleep: noSleep,
    waitMs: 150,
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /SIGKILL 失败/)
  assert.match(result.error, /255/)
  assert.match(result.error, /SIGTERM 阶段也失败过/, '终态要把第一刀的原因一并报出来')
  assert.doesNotMatch(result.error, /\uFFFD/, '别把 U+FFFD 乱码直接甩给用户')
})

// [L12-2026-11-26] Windows 上原来一律跳过 pid 复用核对（只认注入的 readCommand），
// 于是 pid 被复用一个完全不相干的进程时，taskkill /T 会把别人的整棵进程树杀掉。
// 现在改成读 tasklist 的映像名，只认「像不像同一个可执行文件」。
const fakeTasklist = (stdout) => {
  const calls = []
  const exec = (file, args) => {
    calls.push({ file, args: [...args] })
    return stdout
  }
  return { calls, exec }
}

await ok('stopProcess（Windows）：读不到映像名时不做 pid 复用核对', async () => {
  // 非管理员 / tasklist 被裁掉 / 进程刚消失 —— 读不到就当「不知道」，核对跳过；
  // 这里确认跳过不等于报错，也不等于乱杀。
  let aliveFlag = true
  const taskkill = fakeTaskkill([{ code: 0 }], () => {
    aliveFlag = false
  })
  const tasklist = fakeTasklist('INFO: No tasks are running which match the specified criteria.')
  const result = await stopProcess({
    pid: 4245,
    platform: 'win32',
    execFileImpl: taskkill.exec,
    execFileSync: tasklist.exec,
    expectedCommand: 'llama-server',
    alive: () => aliveFlag,
    sleep: noSleep,
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(taskkill.calls.length, 1)
  assert.equal(tasklist.calls.length, 1, '应该去问了一次 tasklist')
  assert.deepEqual(tasklist.calls[0].args, ['/FI', 'PID eq 4245', '/FO', 'CSV', '/NH'])
})

await ok('stopProcess（Windows）：pid 被复用了别的程序时，一个字节都不动它', async () => {
  let killed = false
  const taskkill = fakeTaskkill([{ code: 0 }], () => {
    killed = true
  })
  const tasklist = fakeTasklist('"chrome.exe","9911","Console","1","300,000 K"')
  const result = await stopProcess({
    pid: 9911,
    platform: 'win32',
    execFileImpl: taskkill.exec,
    execFileSync: tasklist.exec,
    expectedCommand: 'C:/Users/Lyonl/.workbuddy/local-llm/bin/b11012/llama-server.exe',
    alive: () => true,
    sleep: noSleep,
  })
  assert.equal(result.ok, false, 'pid 上跑的是 chrome，不该当成自己的后端')
  assert.equal(killed, false, '不能对别人的进程树发 taskkill')
  assert.match(result.error, /chrome.exe/)
  assert.match(result.error, /pid 被复用了/)
})

await ok('stopProcess（Windows）：映像名对得上就照常杀（带路径也认）', async () => {
  let aliveFlag = true
  const taskkill = fakeTaskkill([{ code: 0 }], () => {
    aliveFlag = false
  })
  const tasklist = fakeTasklist('"llama-server.exe","4246","Console","1","12,000,000 K"')
  const result = await stopProcess({
    pid: 4246,
    platform: 'win32',
    execFileImpl: taskkill.exec,
    execFileSync: tasklist.exec,
    expectedCommand: 'C:/Users/Lyonl/.workbuddy/local-llm/bin/b11012/llama-server.exe',
    alive: () => aliveFlag,
    sleep: noSleep,
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(taskkill.calls.length, 1)
})

// [L12b-2026-11-26] .cmd / .bat 走的是 shell:true（runDetached 的 needsShell），真正被
// spawn 的是 cmd.exe，pid 也是 cmd.exe 的。原来拿「pnpm.cmd」跟 tasklist 报的「cmd.exe」
// 比必然不等 → 每次点「停止」都报「pid 被复用了，不动它」，后端根本杀不掉：
// 第一轮的 P0（停不掉后端）会以另一种形式复活，而且只在 .cmd 用户身上出现。
await ok('stopProcess（Windows）：.cmd 包装器起来的是 cmd.exe，仍然停得掉', async () => {
  let aliveFlag = true
  const taskkill = fakeTaskkill([{ code: 0 }], () => {
    aliveFlag = false
  })
  const tasklist = fakeTasklist('"cmd.exe","4247","Console","1","12,000 K"')
  const result = await stopProcess({
    pid: 4247,
    platform: 'win32',
    execFileImpl: taskkill.exec,
    execFileSync: tasklist.exec,
    expectedCommand: 'C:/Program Files/nodejs/pnpm.cmd',
    alive: () => aliveFlag,
    sleep: noSleep,
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(taskkill.calls.length, 1, '.cmd 用户必须能停下自己的后端')
})

await ok('stopProcess（Windows）：.bat 包装器同理', async () => {
  let aliveFlag = true
  const taskkill = fakeTaskkill([{ code: 0 }], () => {
    aliveFlag = false
  })
  const tasklist = fakeTasklist('"cmd.exe","4248","Console","1","12,000 K"')
  const result = await stopProcess({
    pid: 4248,
    platform: 'win32',
    execFileImpl: taskkill.exec,
    execFileSync: tasklist.exec,
    expectedCommand: 'D:/tools/start-llama.bat',
    alive: () => aliveFlag,
    sleep: noSleep,
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(taskkill.calls.length, 1)
})

await ok('stopProcess（Windows）：.cmd 放行不许放宽到 exe 期望值', async () => {
  // 反向：期望 llama-server.exe、pid 上却是 cmd.exe —— 那可能是用户的 cmd 窗口，
  // 不能因为「cmd.exe 也算包装器」就一律放行。
  let killed = false
  const taskkill = fakeTaskkill([{ code: 0 }], () => {
    killed = true
  })
  const tasklist = fakeTasklist('"cmd.exe","4249","Console","1","12,000 K"')
  const result = await stopProcess({
    pid: 4249,
    platform: 'win32',
    execFileImpl: taskkill.exec,
    execFileSync: tasklist.exec,
    expectedCommand: 'C:/Users/Lyonl/.workbuddy/local-llm/bin/b11012/llama-server.exe',
    alive: () => true,
    sleep: noSleep,
  })
  assert.equal(result.ok, false, 'exe 期望值遇到 cmd.exe 必须继续拦')
  assert.equal(killed, false)
  assert.match(result.error, /pid 被复用了/)
})

await ok('isProcessAlive：EPERM 也算活着', async () => {
  const throws = (code) => () => {
    const error = new Error(code)
    error.code = code
    throw error
  }
  // 自己的 pid 一定活着（跨平台都成立），用它当「真活着」的样本
  assert.equal(isProcessAlive(process.pid), true)
  assert.equal(isProcessAlive(process.pid, throws('EPERM')), true)
  assert.equal(isProcessAlive(process.pid, throws('ESRCH')), false)
  assert.equal(isProcessAlive(0), false)
  assert.equal(isProcessAlive(undefined), false)
})

// ── 扫模型的边界 ────────────────────────────────────────────────────────

await ok('扫本机 gguf：命中上限就停，并标 truncated', async () => {
  // 一个目录里有 50 个 gguf，上限 5 → 只收 5 个
  const names = Array.from({ length: 50 }, (_, index) => `m${index}.gguf`)
  const list = scanLocalModels({
    dirs: ['/models'],
    exists: () => true,
    listDir: () => names,
    statSize: () => 1024,
    maxModels: 5,
  })
  assert.equal(list.length, 5)
  assert.equal(list.truncated, true)
})

await ok('扫本机 gguf：访问节点上限就停', async () => {
  const names = Array.from({ length: 1000 }, (_, index) => `f${index}.txt`)
  let calls = 0
  const list = scanLocalModels({
    dirs: ['/models'],
    // 根目录存在、子目录一律不存在：这样只有最外层会 listDir 一次
    exists: (target) => target === '/models',
    listDir: () => {
      calls += 1
      return names
    },
    statSize: () => 0,
    maxEntries: 100,
  })
  assert.equal(list.length, 0)
  assert.equal(list.truncated, true)
  assert.equal(calls, 1, '一旦超限就不该再往下走')
})

await ok('扫本机 gguf：Downloads 只扫一层', async () => {
  const tree = {
    '/home/u/Downloads': ['a.gguf', 'somedir'],
    // 这个子目录里有 gguf，但 Downloads 被限成 depth 1，所以不该被看见
    '/home/u/Downloads/somedir': ['deep.gguf'],
    '/home/u/models': ['b.gguf'],
  }
  const list = scanLocalModels({
    dirs: ['/home/u/Downloads', '/home/u/models'],
    depth: 2,
    exists: () => true,
    listDir: (dir) => tree[dir] ?? [],
    statSize: () => 1024,
  })
  const names = list.map((item) => item.name)
  assert.deepEqual(names, ['a.gguf', 'b.gguf'])
})

await ok('扫本机 gguf：默认按预算递归，覆盖 gguf/家族/变体/子目录/权重', async () => {
  const variant = '/models/gguf/qwen4-35b-a3b/UD-IQ4_XS'
  const dir = variant + '/restored-v3'
  const tree = {
    '/models': ['gguf', 'notes.txt'],
    '/models/gguf': ['qwen4-35b-a3b'],
    '/models/gguf/qwen4-35b-a3b': ['UD-IQ4_XS'],
    [variant]: ['restored-v3'],
    [dir]: ['Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf', 'Qwen4-35B-A3B-UD-IQ4_XS-00002-of-00002.gguf', 'mmproj-BF16.gguf'],
  }
  const list = scanLocalModels({
    dirs: ['/models'],
    exists: (target) => target === '/models' || target.startsWith('/models/'),
    listDir: (target) => tree[target] ?? [],
    statIsDir: (target) => Object.hasOwn(tree, target),
    statSize: (target) => (target.endsWith('00002-of-00002.gguf') ? 200 : /\.gguf$/.test(target) ? 100 : 1),
    readHead: () => '',
    readMeta: (target) => (target.endsWith('mmproj-BF16.gguf') ? { 'general.type': 'mmproj' } : { 'general.name': 'Qwen4-35B-A3B' }),
  })
  const first = list.find((item) => item.name === 'Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf')
  assert.ok(first, '四层目录下的主权重必须被默认扫描收录')
  assert.equal(first.sizeBytes, 300, '分片体积按整组求和')
  assert.equal(first.shardCount, 2)
  assert.equal(list.some((item) => item.name.includes('00002-of-00002')), false, '后续分片不单独列出')
  assert.equal(list.find((item) => item.name === 'mmproj-BF16.gguf')?.mmproj, true, '投影文件标为 mmproj')
})

await ok('扫本机 gguf：没超限时不谎报 truncated', async () => {
  const list = scanLocalModels({
    dirs: ['/models'],
    exists: () => true,
    listDir: () => ['a.gguf', 'b.gguf'],
    statSize: () => 1024,
  })
  assert.equal(list.length, 2)
  assert.equal(list.truncated, false)
  assert.equal(list.scannedEntries, 2)
})

// [P2-c-2026-12-24] 时间预算与目录身份去重 —— 慢盘（网络挂载）与符号链接循环的边界。
await ok('扫本机 gguf：时间预算用尽就停，并标 truncated', async () => {
  // 条目数封顶挡不住慢盘：一次 readdir 就几十毫秒时，必须按时间停，
  // 否则面板上就是「点了没反应」，而宿主主线程被同步 IO 钉住。
  let clock = 0
  const list = scanLocalModels({
    dirs: ['/models'],
    exists: () => true,
    listDir: () => {
      clock += 1_000
      return ['a.gguf', 'b.gguf', 'c.gguf']
    },
    statIsDir: () => false,
    statSize: () => 1024,
    now: () => clock,
    maxScanMs: 500,
  })
  assert.equal(list.length, 0, '超时后一个都不该收')
  assert.equal(list.truncated, true, '超时要标成清单被截断，不能假装扫全了')
})

await ok('扫本机 gguf：目录身份去重，符号链接循环不会往下钻', async () => {
  // ~/models/loop -> ~/models：路径名每深一层都不一样，只有 dev:ino 认得出是同一个目录。
  const tree = {
    '/models': ['loop', 'a.gguf'],
    '/models/loop': ['loop', 'b.gguf'],
  }
  let dirCalls = 0
  const list = scanLocalModels({
    dirs: ['/models'],
    exists: () => true,
    listDir: (dir) => {
      dirCalls += 1
      return tree[dir] ?? []
    },
    statIsDir: (target) => Object.hasOwn(tree, target),
    statSize: () => 1024,
    dirId: () => 'd:1:1',
  })
  assert.deepEqual(list.map((item) => item.name), ['a.gguf'])
  assert.equal(list.truncated, false, '这是拦住了循环，不是撞到了上限')
  assert.equal(dirCalls, 1, '同一个目录只该被枚举一次')
})

// ── Ollama 存储 ───────────────────────────────────────────────────────

// ollama 的权重文件叫 sha256-<摘要>，没有扩展名；名字在 manifests 的**路径**里。
// 这两条用例全部走注入的假 fs，不依赖这台机器装没装 ollama。
const ollamaStub = (root = '/store') => {
  const blob = 'sha256-' + 'a'.repeat(64)
  const manifest = JSON.stringify({
    schemaVersion: 2,
    layers: [
      { mediaType: 'application/vnd.ollama.image.model', digest: 'sha256:' + 'a'.repeat(64), size: 500 },
      { mediaType: 'application/vnd.ollama.image.template', digest: 'sha256:' + 'b'.repeat(64), size: 1723 },
    ],
  })
  const meta = JSON.stringify({
    kv: {
      'general.architecture': 'qwen3',
      'general.name': 'Qwen3 8B',
      'general.file_type': 15,
      'qwen3.context_length': 40960,
    },
  })
  const tree = {
    [root]: ['manifests', 'blobs', 'metadata'],
    [root + '/manifests']: ['registry.ollama.ai'],
    [root + '/manifests/registry.ollama.ai']: ['library'],
    [root + '/manifests/registry.ollama.ai/library']: ['qwen3'],
    [root + '/manifests/registry.ollama.ai/library/qwen3']: ['8b'],
    [root + '/blobs']: [blob],
    [root + '/metadata']: [],
  }
  return {
    blob,
    roots: [root],
    exists: (p) => tree[p] !== undefined || p === `${root}/blobs/${blob}` || p === `${root}/manifests/registry.ollama.ai/library/qwen3/8b`,
    listDir: (dir) => tree[dir] ?? [],
    statSize: (p) => (p === `${root}/blobs/${blob}` ? 500 : 400),
    readText: (p) => {
      if (p.endsWith('/8b')) return manifest
      if (p.includes('/metadata/')) return meta
      return ''
    },
  }
}

await ok('ollama：从 manifests 路径还原出 tag，并指回 blobs 里的权重', async () => {
  const stub = ollamaStub()
  const list = scanOllamaModels(stub)
  assert.equal(list.length, 1)
  assert.equal(list[0].name, 'qwen3:8b')
  assert.equal(list[0].path, '/store/blobs/' + stub.blob)
  assert.deepEqual(list[0].tags, ['qwen3:8b'])
  assert.equal(list[0].source, 'ollama')
  assert.equal(list[0].engine, 'ollama')
  assert.equal(list[0].port, 11434)
  assert.equal(list[0].mmproj, false)
})

await ok('ollama：metadata 的 GGUF kv 翻成可读名与量化（file_type 15 = Q4_K_M）', async () => {
  const stub = ollamaStub()
  const hit = scanOllamaModels(stub)[0]
  assert.equal(hit.modelName, 'Qwen3 8B')
  assert.equal(hit.architecture, 'qwen3')
  assert.equal(hit.quantization, 'Q4_K_M')
  assert.equal(hit.contextLength, 40960)
})

await ok('ollama：latest 这种 tag 不加冒号，其它 tag 拼成 name:tag', async () => {
  const stub = ollamaStub()
  const dir = '/store/manifests/registry.ollama.ai/library/qwen3'
  const base = stub.listDir
  const list = scanOllamaModels({
    ...stub,
    exists: (p) => p === dir + '/latest' || stub.exists(p),
    listDir: (d) => (d === dir ? ['8b', 'latest'] : base(d)),
    readText: (p) => (p === dir + '/latest' ? stub.readText(dir + '/8b') : stub.readText(p)),
  })
  assert.equal(list.length, 1, '同一个 blob 被两个 tag 引用时合并成一条')
  assert.deepEqual([...list[0].tags].sort(), ['qwen3', 'qwen3:8b'])
})

await ok('ollama：blob 不在磁盘上时不列（清单里不能出现起不来的模型）', async () => {
  const stub = ollamaStub()
  const list = scanOllamaModels({ ...stub, exists: () => false })
  assert.equal(list.length, 0)
})

await ok('ollama：只有 adapter/mmproj 层时不算主模型', async () => {
  const stub = ollamaStub()
  const manifest = JSON.stringify({
    layers: [{ mediaType: 'application/vnd.ollama.image.adapter', digest: 'sha256:' + 'a'.repeat(64), size: 10 }],
  })
  const list = scanOllamaModels({ ...stub, readText: (p) => (p.endsWith('/8b') ? manifest : '') })
  assert.equal(list.length, 0)
})

await ok('ollama：路径带尾斜杠时不当目录递归（Windows 的 exists 语义）', async () => {
  // 真机踩过：existsSync('文件/') 在 Windows 上也是 true，用尾斜杠判目录会
  // 把每个 manifest 当成目录继续下钻，结果一个模型都读不到。
  const stub = ollamaStub()
  const list = scanOllamaModels({ ...stub, exists: () => true })
  assert.equal(list.length, 1, '全部存在（模拟 Windows 的尾斜杠语义）时仍要读到 manifest')
})

await ok('主扫描：把 ollama 的模型并进同一张表，且不重复列', async () => {
  const stub = ollamaStub()
  const list = scanLocalModels({
    dirs: ['/models'],
    depth: 1,
    exists: (p) => p === '/models' || p === '/models/other.gguf' || stub.exists(p),
    listDir: (dir) => (dir === '/models' ? ['other.gguf'] : stub.listDir(dir)),
    statSize: (p) => (p === '/models/other.gguf' ? 900 : stub.statSize(p)),
    readText: stub.readText,
    ollamaRoots: stub.roots,
  })
  const names = list.map((item) => item.name)
  assert.deepEqual(names.sort(), ['other.gguf', 'qwen3:8b'])
  assert.equal(list.find((item) => item.name === 'qwen3:8b').source, 'ollama')
})

await ok('主扫描：假 fs 没给 ollamaRoots 时不去真实目录（不谎报 truncated）', async () => {
  // 单测普遍写 exists: () => true，若真去探标准位置会把假树当 ollama 存储钻到底。
  const list = scanLocalModels({
    dirs: ['/models'],
    exists: () => true,
    listDir: () => ['a.gguf'],
    statSize: () => 1024,
  })
  assert.equal(list.length, 1)
  assert.equal(list.truncated, false)
})

await ok('魔数判定：无扩展名的 GGUF 也收，带后缀的杂项不开文件', async () => {
  const list = scanLocalModels({
    dirs: ['/models'],
    depth: 1,
    exists: (p) => p === '/models' || p.startsWith('/models/'),
    listDir: () => ['blob-no-ext', 'notes.md', 'weights'],
    statSize: () => 10 * 1024 * 1024,
    readHead: (p) => (p.endsWith('blob-no-ext') || p.endsWith('weights') ? 'GGUF' : 'PK\x03\x04'),
  })
  const names = list.map((item) => item.name).sort()
  assert.deepEqual(names, ['blob-no-ext', 'weights'])
  assert.equal(list.truncated, false)
})

await ok('反查：adopt 拿一个 blob 路径能问出它的 tag（正反斜杠都认）', async () => {
  const stub = ollamaStub()
  const hit = ollamaModelFor('/store/blobs/' + stub.blob, stub)
  assert.deepEqual(hit?.tags, ['qwen3:8b'])
  assert.deepEqual(ollamaModelFor('\\store\\blobs\\' + stub.blob, stub)?.tags, ['qwen3:8b'])
  assert.equal(ollamaModelFor('/models/other.gguf', stub), undefined)
  assert.equal(ollamaModelFor('', stub), undefined)
  assert.equal(ollamaModelFor('/store/blobs/' + stub.blob, { ...stub, models: [] }), undefined, '给了现成清单就不该再扫盘')
})

await ok('roots：标准位置都探得到，但“像 ollama 存储”才算数', async () => {
  const all = ollamaModelRoots({ exists: () => true, listDir: () => ['manifests'], env: {} })
  assert.ok(all.length >= 2, 'Win/mac/Linux 至少各给了候选：' + JSON.stringify(all))
  assert.ok(all.every((p) => typeof p === 'string' && !p.includes('undefined'), JSON.stringify(all)))
  // 同一个位置存在但没有 manifests/blobs 子目录 → 只是个同名普通目录，不能当库
  const plain = ollamaModelRoots({ exists: (p) => p === all[0], listDir: () => [], env: {} })
  assert.deepEqual(plain, [])
})

await ok('roots：OLLAMA_MODELS 指哪就扫哪（自定义存储位置）', async () => {
  const marker = 'custom-' + 'store'
  const roots = ollamaModelRoots({
    exists: (p) => p.includes(marker) && (p === '/data/' + marker || p.endsWith('/manifests')),
    listDir: () => [],
    env: { OLLAMA_MODELS: '/data/' + marker },
  })
  assert.equal(roots.length, 1)
  assert.equal(roots[0], '/data/' + marker, 'env 给的位置必须排最前，且原样用（不拼到 home 底下）')
})

// ── PATH 读取（大小写）────────────────────────────────────────────────

await ok('envPathValue：PATH / Path 两种键都能读到', async () => {
  assert.equal(envPathValue({ PATH: 'a;b' }), 'a;b')
  assert.equal(envPathValue({ Path: 'c;d' }), 'c;d')
  assert.equal(envPathValue({ path: 'e;f' }), 'e;f')
  assert.equal(envPathValue({}), '')
  assert.equal(envPathValue(null), '')
  // 不给参数时读宿主自己的 PATH（默认参数），并且读得到非空值
  assert.equal(envPathValue(), envPathValue(process.env))
  assert.notEqual(envPathValue(), '')
})


// ── GGUF 元数据（v0.4.6：普通 .gguf 也显示真名）──────────────────────

/** 造一个真的 GGUF 头部：magic + version + n_tensors + n_kv + KV*（键按写入顺序） */
const ggufBytes = (entries, { version = 3, nTensors = 1 } = {}) => {
  const u32 = (v) => {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(v >>> 0)
    return b
  }
  const u64 = (v) => {
    const b = Buffer.alloc(8)
    b.writeBigUInt64LE(BigInt(v))
    return b
  }
  const str = (s) => {
    const raw = Buffer.from(s, 'utf8')
    return Buffer.concat([u64(raw.length), raw])
  }
  const parts = [Buffer.from('GGUF', 'latin1'), u32(version), u64(nTensors), u64(entries.length)]
  for (const [name, kind, value] of entries) {
    parts.push(str(name), u32(kind === 'str' ? 8 : kind === 'array' ? 9 : kind === 'u32' ? 4 : kind === 'u64' ? 10 : 2))
    if (kind === 'str') parts.push(str(value))
    else if (kind === 'array') parts.push(value)
    else parts.push(kind === 'u32' ? u32(value) : kind === 'u64' ? u64(value) : (() => {
      const b = Buffer.alloc(2)
      b.writeUInt16LE(value)
      return b
    })())
  }
  return Buffer.concat(parts)
}
/** 字符串数组的载荷：elemType=8 + count + 交错存储的 (u64 len + 载荷) */
const strArray = (items) => {
  const head = Buffer.alloc(12)
  head.writeUInt32LE(8, 0)
  head.writeBigUInt64LE(BigInt(items.length), 4)
  const body = items.map((s) => {
    const raw = Buffer.from(s, 'utf8')
    const lb = Buffer.alloc(8)
    lb.writeBigUInt64LE(BigInt(raw.length))
    return Buffer.concat([lb, raw])
  })
  return Buffer.concat([head, ...body])
}
/** 只给 readRange + fileSize 的假文件（走 readGgufMeta 的虚拟分支，不碰磁盘） */
const fakeFile = (bytes) => ({
  readRange: (p, pos, n) => (pos >= bytes.length ? Buffer.alloc(0) : bytes.subarray(pos, Math.min(bytes.length, pos + n))),
  fileSize: () => bytes.length,
})

await ok('GGUF 元数据：读出真名/架构/量化/上下文（35B 那台机的形状）', async () => {
  const bytes = ggufBytes([
    ['general.architecture', 'str', 'qwen35moe'],
    ['general.name', 'str', 'Qwen36_35B A3B REAP 0.25 V2 Fixed'],
    ['general.basename', 'str', 'Qwen36_35B'],
    ['general.size_label', 'str', 'A3B'],
    ['general.file_type', 'u32', 15],
    ['general.type', 'str', 'model'],
    ['qwen35moe.context_length', 'u32', 262144],
  ])
  const meta = readGgufMeta('/models/m.gguf', fakeFile(bytes))
  assert.equal(meta['general.name'], 'Qwen36_35B A3B REAP 0.25 V2 Fixed')
  assert.equal(meta['general.file_type'], 15)
  assert.equal(meta['qwen35moe.context_length'], 262144)
  assert.equal(meta['general.size_label'], 'A3B')
})

await ok('GGUF 元数据：整块读头部会漏键——长 chat_template 之后的值照样读得到', async () => {
  // 老探针的败因：tokenizer 表和 chat_template 把窗口撑满，general.file_type 被截断。
  const bytes = ggufBytes([
    ['tokenizer.ggml.tokens', 'array', strArray(['a', 'bb', 'ccc'])],
    ['tokenizer.chat_template', 'str', 'x'.repeat(300 * 1024)],
    ['general.file_type', 'u32', 15],
    ['general.architecture', 'str', 'qwen3'],
  ])
  const meta = readGgufMeta('/models/m.gguf', fakeFile(bytes))
  assert.equal(meta['general.file_type'], 15, '被大字符串挡住的最关键那个键必须还在')
  assert.equal(meta['general.architecture'], 'qwen3')
  assert.equal(meta['tokenizer.chat_template'], undefined, '超大字符串只走位，不占内存')
  assert.equal(meta['tokenizer.ggml.tokens'], undefined, '字符串数组同样只走位')
})

await ok('GGUF 元数据：字符串数组第一条就跨块时不把载荷当长度', async () => {
  // 交错存储：读成“长度表”会算出 2.7e22 这种天文数字，那是游标错位的信号。
  const bytes = ggufBytes([
    ['tokenizer.ggml.tokens', 'array', strArray(['z'.repeat(300 * 1024), 'tail'])],
    ['general.name', 'str', 'after-big-array'],
  ])
  const meta = readGgufMeta('/models/m.gguf', fakeFile(bytes))
  assert.equal(meta['general.name'], 'after-big-array')
})

await ok('GGUF 元数据：不是 GGUF / 版本太老 / n_kv 离谱 → 空对象，不抛', async () => {
  assert.deepEqual(readGgufMeta('/x', fakeFile(Buffer.from('PK\u0003\u0004not-a-gguf-at-all............'))), {})
  const old = ggufBytes([['general.name', 'str', 'x']], { version: 1 })
  assert.deepEqual(readGgufMeta('/x', fakeFile(old)), {})
  const many = Buffer.alloc(24)
  many.write('GGUF', 0, 'latin1')
  many.writeUInt32LE(3, 4)
  many.writeBigUInt64LE(999999n, 16)
  assert.deepEqual(readGgufMeta('/x', fakeFile(many)), {})
  // 半截文件（第二个键只剩几个字节）也只要返回已拿到的键，不能把半截当值
  const full = ggufBytes([['general.name', 'str', 'half'], ['general.file_type', 'u32', 15]])
  assert.equal(readGgufMeta('/x', fakeFile(full.subarray(0, 62)))['general.name'], 'half')
  assert.equal(readGgufMeta('/x', fakeFile(full.subarray(0, 62)))['general.file_type'], undefined)
})

await ok('GGUF 元数据：折进条目时给紧凑名，mmproj 按 general.type 认', async () => {
  const model = decorateWithGgufMeta({ name: 'local_model.gguf' }, {
    'general.architecture': 'qwen35moe',
    'general.name': 'Qwen36_35B A3B REAP 0.25 V2 Fixed',
    'general.basename': 'Qwen36_35B',
    'general.size_label': 'A3B',
    'general.file_type': 15,
    'general.type': 'model',
    'qwen35moe.context_length': 262144,
  })
  assert.equal(model.readableName, 'Qwen36_35B A3B')
  assert.equal(model.modelName, 'Qwen36_35B A3B REAP 0.25 V2 Fixed')
  assert.equal(model.quantization, 'Q4_K_M')
  assert.equal(model.contextLength, 262144)
  assert.equal(model.mmproj, undefined)
  // 投影被改名成 local_model.gguf 时，文件名里没有 .mmproj.，只能靠元数据认
  const proj = decorateWithGgufMeta({ name: 'local_model.gguf' }, {
    'general.architecture': 'clip',
    'general.type': 'mmproj',
    // 99 是确实没有对应名字的编号（32 起是 Q4_0_4_4 / TQ1_0 这些 repack 量化，表里有）
    'general.file_type': 99,
  })
  assert.equal(proj.mmproj, true)
  assert.equal(proj.quantization, undefined, '量化表里没有的编号不显示')
  // 没有 general.name 的裸文件：不瞎编名字
  const bare = decorateWithGgufMeta({ name: 'a.gguf' }, { 'general.file_type': 15 })
  assert.equal(bare.readableName, undefined)
  assert.equal(bare.modelName, undefined)
  assert.equal(bare.quantization, 'Q4_K_M')
})

await ok('主扫描：普通 gguf 也读元数据补名字（可关 / 可限次 / mmproj 不读）', async () => {
  const base = {
    dirs: ['/models'],
    depth: 1,
    exists: (p) => p === '/models' || p.startsWith('/models/'),
    listDir: () => ['a.gguf', 'proj.mmproj.gguf'],
    statSize: () => 12 * 1024 * 1024,
    readHead: () => '',
    readMeta: (p) =>
      p.endsWith('a.gguf')
        ? { 'general.name': 'A Name', 'general.architecture': 'llama', 'general.file_type': 15, 'llama.context_length': 8192 }
        : {},
  }
  const list = scanLocalModels(base)
  const a = list.find((item) => item.name === 'a.gguf')
  assert.equal(a.modelName, 'A Name')
  assert.equal(a.quantization, 'Q4_K_M')
  assert.equal(a.contextLength, 8192)
  assert.equal(list.metaReads, 1, 'mmproj 不白开文件')
  const off = scanLocalModels({ ...base, ggufMeta: false })
  assert.equal(off.find((item) => item.name === 'a.gguf').modelName, undefined)
  assert.equal(off.metaReads, 0)
  const limited = scanLocalModels({ ...base, maxMetaReads: 0 })
  assert.equal(limited.metaReads, 1, '0 会被当成“没给”，回落默认上限')
  // 元数据读取抛异常不能把整趟扫描带崩
  const boom = scanLocalModels({ ...base, readMeta: () => { throw new Error('x') } })
  assert.equal(boom.length, 2)
  assert.equal(boom.find((item) => item.name === 'a.gguf').modelName, undefined)
})


console.log(`${passed} 项通过`)
