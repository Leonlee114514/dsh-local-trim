/**
 * 一步到位：探测端点 → 注册 provider 的离线测试。
 *
 * 用假 fetch 模拟四种后端（llama.cpp / Ollama / vLLM / LM Studio）的 /v1/models，
 * 以及假 settings 服务，验证：
 *   1. 探测成功时 profile 字段正确、写进 llm-pi-ai.providers
 *   2. 已有可用本地 provider 时不写入任何配置（不覆盖用户现有设置）
 *   3. 端点全挂时给出可读的失败原因，不抛
 *   4. provision: false 时完全不动
 */

import {
  DEFAULT_ENDPOINTS,
  buildProfile,
  modelsFromOllamaPayload,
  modelsFromOpenAIPayload,
  normalizeEndpoint,
  probeEndpoint,
  probeModelCapabilities,
  probeFirstAvailable,
  registerProvider,
  unregisterProvider,
  upgradeThinkingProfile,
} from '../lib/provision.js'
// 测试会调 apply()，把日志写到临时文件，别污染 ~/.dsh/local-llm/local-trim.log。
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
process.env.DSH_LOCAL_TRIM_LOG = process.env.DSH_LOCAL_TRIM_LOG || join(tmpdir(), 'dsh-local-trim.test.log')
const { apply } = await import('../lib/index.js')

let fail = 0
const check = (label, ok, extra = '') => {
  if (!ok) fail += 1
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? `  ${extra}` : ''}`)
}

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
})

const LLAMACPP_BODY = {
  object: 'list',
  data: [
    {
      id: 'qwen35moe-local',
      meta: { n_ctx: 65536, n_predict: 8192, n_ctx_train: 262144 },
    },
  ],
}
const OLLAMA_BODY = { object: 'list', data: [{ id: 'llama3.2:3b' }] }
const OLLAMA_NATIVE = { models: [{ name: 'llama3.2:3b', model: 'llama3.2:3b' }] }

console.log('\n=== 1. 端点规范化 ===')
check('补 /v1', normalizeEndpoint('http://127.0.0.1:8080') === 'http://127.0.0.1:8080/v1')
check('去尾斜杠', normalizeEndpoint('http://127.0.0.1:8080/v1/') === 'http://127.0.0.1:8080/v1')
check('保留已有版本段', normalizeEndpoint('http://h:9000/v1beta') === 'http://h:9000/v1beta')
check('空串保持空', normalizeEndpoint('  ') === '')

console.log('\n=== 2. 模型列表解析 ===')
const llama = modelsFromOpenAIPayload(LLAMACPP_BODY)
check('llama.cpp 取到 n_ctx', llama.length === 1 && llama[0].contextWindow === 65536, JSON.stringify(llama))
check('llama.cpp 不算猜', llama[0].guessedContext === false)
const ollama = modelsFromOpenAIPayload(OLLAMA_BODY)
check('无 n_ctx 时兜底并标记为猜', ollama[0].guessedContext === true)
const native = modelsFromOllamaPayload(OLLAMA_NATIVE)
check('Ollama 原生 /api/tags 解析', native.length === 1 && native[0].id === 'llama3.2:3b')

console.log('\n=== 3. 探测成功 / 失败 ===')
const hit = await probeEndpoint({
  baseURL: 'http://127.0.0.1:8090',
  fetchImpl: async (url) => (url === 'http://127.0.0.1:8090/v1/models' ? jsonResponse(LLAMACPP_BODY) : jsonResponse({}, 404)),
})
check('命中时 ok=true', hit.ok === true)
check('命中时 baseURL 带 /v1', hit.baseURL === 'http://127.0.0.1:8090/v1')
check('命中时带回模型', hit.models.length === 1 && hit.models[0].id === 'qwen35moe-local')

const miss = await probeEndpoint({
  baseURL: 'http://127.0.0.1:11434',
  fetchImpl: async () => {
    throw new Error('ECONNREFUSED')
  },
})
check('全挂时 ok=false', miss.ok === false)
check('全挂时给出原因', miss.attempts.some((a) => String(a.reason).includes('ECONNREFUSED')), JSON.stringify(miss.attempts))

const fallback = await probeEndpoint({
  baseURL: 'http://127.0.0.1:11434',
  fetchImpl: async (url) => {
    if (url.endsWith('/api/tags')) return jsonResponse(OLLAMA_NATIVE)
    return jsonResponse({}, 404)
  },
})
check('OpenAI 层 404 时退回 Ollama 原生', fallback.ok === true && fallback.via === 'ollama')

console.log('\n=== 4. 依次探测取第一个可用的 ===')
const order = []
const first = await probeFirstAvailable({
  endpoints: DEFAULT_ENDPOINTS,
  fetchImpl: async (url) => {
    order.push(url)
    if (url.startsWith('http://127.0.0.1:11434')) return jsonResponse(OLLAMA_BODY)
    return jsonResponse({}, 404)
  },
})
check('跳过 8090 命中 11434', first.ok === true && first.baseURL.includes('11434'), first.baseURL)
check('尝试顺序从 8090 开始', order[0].startsWith('http://127.0.0.1:8090'), order[0])

console.log('\n=== 5. profile 生成 ===')
const profile = buildProfile({ provider: 'local-llamacpp', baseURL: hit.baseURL, models: hit.models })
check('api 为 openai-completions', profile.api === 'openai-completions')
check('窗口取自 n_ctx', profile.defaultContextWindow === 65536)
check('maxTokens 取自 n_predict', profile.defaultMaxTokens === 8192)
check('模型带 input:text', JSON.stringify(profile.models[0].input) === '["text"]')
check('显示名带后端', profile.displayName.includes('llama.cpp'), profile.displayName)
check('默认公布二元思考档 Off / High', JSON.stringify(profile.models?.[0]?.reasoningEfforts) === '{"off":null,"high":"high"}', JSON.stringify(profile.models?.[0]?.reasoningEfforts))
check('thinkingFormat 一起写进 compat', profile.compat?.thinkingFormat === 'chat-template')
check('enable_thinking 绑定 thinking.enabled 动态变量（不是写死常量）', profile.compat?.chatTemplateKwargs?.enable_thinking?.$var === 'thinking.enabled', JSON.stringify(profile.compat?.chatTemplateKwargs))
check('未指定默认档时交给 DSH 的 implied default（Off）', profile.reasoning === undefined)
check('默认不声明 apiKeyEnv（声明了就必须能解析到值，否则选择器里看不到这个 provider）', profile.apiKeyEnv === undefined, String(profile.apiKeyEnv))
check('默认带一个兜底 Authorization 头（pi-ai 没有 key 也没有这个头会直接抛）', profile.headers?.Authorization === 'Bearer local', JSON.stringify(profile.headers))

const noKwargs = buildProfile({
  provider: 'x',
  baseURL: 'http://127.0.0.1:8000/v1',
  models: hit.models,
  chatTemplateKwargs: null,
})
// chatTemplateKwargs:null 的语义是「保留后端自己的思考模式」—— 此时 profile 里不写
// compat（交给后端模板）。但要覆盖一条已经写着 enable_thinking:false 的旧配置，
// 光「不写」是清不掉的（settings.update 走 mergeLayers，缺键=不动），
// 那一步由 lib/index.js 的 clearStaleCompat() 补，这里只钉住 buildProfile 的产出形状。
check('传 null 时不写 compat', noKwargs.compat === undefined, JSON.stringify(noKwargs.compat))

const named = buildProfile({
  provider: 'x',
  baseURL: 'http://127.0.0.1:8000/v1',
  models: hit.models,
  apiKeyEnv: 'MY_LOCAL_KEY',
})
check('显式给了 apiKeyEnv 才写进去', named.apiKeyEnv === 'MY_LOCAL_KEY', String(named.apiKeyEnv))
check('声明了凭据引用就不再塞兜底 Authorization（会和真 key 抢同一个头）', named.headers === undefined, JSON.stringify(named.headers))

console.log('\n=== 5b. thinking 旧配置升级（普适生成 Off / High） ===')
{
  const legacy = { api: 'openai-completions', compat: { thinkingFormat: 'chat-template', chatTemplateKwargs: { enable_thinking: false } }, models: [{ id: 'm', reasoningEfforts: { off: null, low: 'low' } }] }
  const up = upgradeThinkingProfile(legacy)
  check('旧静态 false + low → 动态变量 + Off/High', up.changed === true && up.profile.compat.chatTemplateKwargs.enable_thinking.$var === 'thinking.enabled' && JSON.stringify(up.profile.models[0].reasoningEfforts) === '{"off":null,"high":"high"}', JSON.stringify(up.profile))
  check('升级返回新对象，不原地改入参', legacy.compat.chatTemplateKwargs.enable_thinking === false && legacy.models[0].reasoningEfforts.low === 'low')
  check('已经是 Off/High + 动态变量时不重复改', upgradeThinkingProfile(up.profile).changed === false)
  const trueLegacy = { api: 'openai-completions', compat: { thinkingFormat: 'chat-template', chatTemplateKwargs: { enable_thinking: true } }, models: [{ id: 'm', reasoningEfforts: { off: null, low: 'low' } }] }
  const upTrue = upgradeThinkingProfile(trueLegacy)
  check('旧静态 true 升级后保留默认开启意图（reasoning=high）', upTrue.changed === true && upTrue.profile.reasoning === 'high' && upTrue.profile.compat.chatTemplateKwargs.enable_thinking.$var === 'thinking.enabled')
  const richer = { api: 'openai-completions', compat: { thinkingFormat: 'chat-template', chatTemplateKwargs: { enable_thinking: { $var: 'thinking.enabled' } } }, models: [{ id: 'm', reasoningEfforts: { off: null, low: 'low', medium: 'medium', high: 'high' } }] }
  check('用户手调的更细档位保留，不压成两档', upgradeThinkingProfile(richer).changed === false)
  const optOut = { api: 'openai-completions', compat: { thinkingFormat: 'chat-template', chatTemplateKwargs: { enable_thinking: false } }, models: [{ id: 'embed', reasoningEfforts: false }] }
  check('显式 reasoningEfforts:false 的非思考模型不被升级成可思考', upgradeThinkingProfile(optOut).profile.models[0].reasoningEfforts === false)
  const openaiOnly = { api: 'openai-completions', models: [{ id: 'm', reasoningEfforts: { off: null, low: 'low' } }] }
  check('没有二元 dispatch 的 openai 默认格式不乱改', upgradeThinkingProfile(openaiOnly).changed === false)
  const qwen = { api: 'openai-completions', compat: { thinkingFormat: 'qwen-chat-template' }, models: [{ id: 'm' }] }
  const upQwen = upgradeThinkingProfile(qwen)
  check('qwen-chat-template 原生二元格式也补成 Off/High', upQwen.changed === true && upQwen.profile.models[0].reasoningEfforts.high === 'high')
}

console.log('\n=== 6. 写 settings ===')
const writes = []
const makeSettings = (existing) => ({
  describe: () => [{ ns: 'llm-pi-ai', revision: 7, value: { providers: existing } }],
  update: async (ns, patch, revision) => {
    writes.push({ ns, patch, revision })
  },
})
const okSettings = makeSettings({})
const r1 = await registerProvider({ settings: okSettings, provider: 'local-llamacpp', profile })
check('写入成功', r1.registered === true && writes.length === 1)
check('写的是 llm-pi-ai', writes[0]?.ns === 'llm-pi-ai')
check('带 revision 防冲突', writes[0]?.revision === 7)
check('patch 形状正确', writes[0]?.patch?.providers?.['local-llamacpp']?.baseURL === hit.baseURL)

const skipSettings = makeSettings({ 'local-llamacpp': { baseURL: 'http://keep.me/v1' } })
writes.length = 0
const r2 = await registerProvider({ settings: skipSettings, provider: 'local-llamacpp', profile })
check('已存在时不覆盖', r2.registered === false && writes.length === 0, r2.reason)

const noSettings = await registerProvider({ settings: undefined, provider: 'x', profile })
check('settings 缺失时返回原因而不是抛', noSettings.registered === false && typeof noSettings.reason === 'string')

console.log('\n=== 6b. 删 provider 配置 ===')

/** 可删的假 settings：mutate 的 unset 真的把键去掉，describe 回读也跟着变。 */
const makeMutable = (seed) => {
  let value = { providers: { ...seed } }
  return {
    _meta: { get value() { return value } },
    describe: () => [{ ns: 'llm-pi-ai', revision: 3, value }],
    update: async (ns, patch) => {
      value = { ...value, ...patch, providers: { ...value.providers, ...(patch?.providers ?? {}) } }
    },
    mutate: async (ns, ops) => {
      for (const op of ops) {
        if (op.op !== 'unset') continue
        // 模拟 dsh-settings 的语义：只在「用户层自己定义过」时才真删。
        const [head, id] = op.path
        if (head === 'providers' && value.providers?.[id] !== undefined) {
          const next = { ...value.providers }
          delete next[id]
          value = { ...value, providers: next }
        }
      }
    },
  }
}

const delOk = makeMutable({ 'local-qwen': { baseURL: 'http://127.0.0.1:8090/v1' }, 'local-ollama': { baseURL: 'http://127.0.0.1:11434/v1' } })
const d1 = await unregisterProvider({ settings: delOk, provider: 'local-qwen' })
check('删掉指定的那一条', d1.removed === true && delOk._meta.value.providers['local-qwen'] === undefined)
check('别的 provider 不动', delOk._meta.value.providers['local-ollama'] !== undefined)

const d2 = await unregisterProvider({ settings: delOk, provider: 'local-qwen' })
check('删两次是幂等的', d2.removed === true && d2.already === true)

// 继承自下层 patch 的那种：mutate 把下层的值 set 回来，键还在。
const delInherited = {
  describe: () => [{ ns: 'llm-pi-ai', revision: 4, value: { providers: { 'local-patched': { baseURL: 'http://127.0.0.1:8091/v1' } } } }],
  mutate: async () => {},
}
const d3 = await unregisterProvider({ settings: delInherited, provider: 'local-patched' })
check('inherited 时如实说删不掉', d3.removed === false && d3.inherited === true)
check('inherited 的原因提到下层 patch', /cordis\.patch\.yml|home patch/.test(String(d3.reason)), d3.reason)

// 老版本 settings 没有 mutate：不能假装成功。
const delNoMutate = {
  describe: () => [{ ns: 'llm-pi-ai', revision: 5, value: { providers: { x: {} } } }],
  update: async () => {},
}
const d4 = await unregisterProvider({ settings: delNoMutate, provider: 'x' })
check('没有 mutate 就明说', d4.removed === false && /mutate/.test(String(d4.reason)))

const d5 = await unregisterProvider({ settings: delOk, provider: '' })
check('空 id 直接拒', d5.removed === false && typeof d5.reason === 'string')

const d6 = await unregisterProvider({ settings: undefined, provider: 'x' })
check('settings 缺失也不抛', d6.removed === false && typeof d6.reason === 'string')

console.log('\n=== 7. apply 集成：已有可用 provider 时不写入 ===')
const handlers = new Map()
let updated = 0
const settingsStub = {
  describe: () => [{ ns: 'llm-pi-ai', revision: 1, value: { providers: {} } }],
  update: async () => {
    updated += 1
  },
}
const ctxStub = {
  logger: { info: () => {} },
  get: (n) => {
    if (n === 'tools') return { schemas: () => [], restrict: () => () => {} }
    if (n === 'settings') return settingsStub
    if (n === 'llm')
      return {
        listConfigurableProviders: () => [{ provider: 'my-ollama', baseURL: 'http://127.0.0.1:11434/v1' }],
      }
    if (n === 'agents') return { list: () => [] }
    return undefined
  },
  systemPrompt: { assemble: async () => ({ sections: [], contexts: [], tools: [] }) },
  on: (ev, fn) => {
    handlers.set(ev, fn)
    return () => {}
  },
  effect: () => {},
  inject: () => {},
}
globalThis.fetch = async (url) => (String(url).includes('11434') ? jsonResponse({ object: 'list', data: [{ id: 'llama3.2:3b' }] }) : jsonResponse({}, 404))
apply(ctxStub, { enabled: true, routes: [], injectText: 'L', selfCheck: false, provision: true })
await new Promise((resolve) => setTimeout(resolve, 300))
check('已有可用本地 provider 时不写配置', updated === 0, `updated=${updated}`)

// ── 7b. enabled:false：provision 整条链不跑 ───────────────────────────────
// [P1-1-2026-12-24] 原来只挡 stopped：插件关掉（enabled: false）之后，启动与
// agent/created 两条路仍会探测端口、写 llm-pi-ai；命中「已有本地 provider」时
// 还会继续跑自动对账，把用户手写的 provider 按后端实况重写甚至删掉。
console.log('\n=== 7b. enabled:false 时既不探测也不写配置 ===')
const logSize = () => {
  try {
    return readFileSync(process.env.DSH_LOCAL_TRIM_LOG, 'utf8').length
  } catch {
    return 0
  }
}
const logSince = (offset) => {
  try {
    return readFileSync(process.env.DSH_LOCAL_TRIM_LOG, 'utf8').slice(offset)
  } catch {
    return ''
  }
}
const makeApplyCtx = ({ settings, providers }) => ({
  logger: { info: () => {} },
  get: (n) => {
    if (n === 'tools') return { schemas: () => [], restrict: () => () => {} }
    if (n === 'settings') return settings
    if (n === 'llm') return { listConfigurableProviders: () => providers }
    if (n === 'agents') return { list: () => [] }
    return undefined
  },
  systemPrompt: { assemble: async () => ({ sections: [], contexts: [], tools: [] }) },
  on: () => () => {},
  effect: () => {},
  inject: () => {},
})

let disabledFetches = 0
let disabledUpdates = 0
const disabledSettings = {
  describe: () => [{ ns: 'llm-pi-ai', revision: 1, value: { providers: {} } }],
  update: async () => {
    disabledUpdates += 1
  },
}
const disabledMark = logSize()
globalThis.fetch = async () => {
  disabledFetches += 1
  return jsonResponse({}, 404)
}
apply(
  makeApplyCtx({
    settings: disabledSettings,
    providers: [{ provider: 'my-ollama', baseURL: 'http://127.0.0.1:11434/v1' }],
  }),
  { enabled: false, routes: [], injectText: 'L', selfCheck: true, provision: true },
)
await new Promise((resolve) => setTimeout(resolve, 300))
check('enabled:false 时一次探测请求都不发', disabledFetches === 0, `fetches=${disabledFetches}`)
check('enabled:false 时不写 llm-pi-ai', disabledUpdates === 0, `updates=${disabledUpdates}`)
check(
  '自检把状态说成「已关闭」而不是「探测中」',
  /一步到位\s+插件已关闭（enabled: false），不探测也不写配置/.test(logSince(disabledMark)),
)

// ── 7c. 启动对账默认只报告 ────────────────────────────────────────────────
// [P1-1-2026-12-24] 原来写死 apply: true：只要探测到一条可达的本地 provider，
// 就按后端实况重写它的 models，一个模型都不剩时连整条 provider 一起删。而 targets
// 是「所有被判定为本地的 provider」，包括用户手写的那条。现在默认只报告，
// 真要写必须显式 provision.reconcileApply: true。
console.log('\n=== 7c. 启动对账默认只报告，不写配置 ===')
const declaredProviders = {
  providers: {
    'my-ollama': {
      baseURL: 'http://127.0.0.1:11434/v1',
      models: [{ id: 'llama3.2:3b' }, { id: 'gone:1' }],
    },
  },
}
let reconcileUpdates = 0
const reconcileSettings = {
  describe: () => [{ ns: 'llm-pi-ai', revision: 1, value: declaredProviders }],
  update: async () => {
    reconcileUpdates += 1
  },
}
const reconcileMark = logSize()
globalThis.fetch = async (url) => (String(url).includes('11434') ? jsonResponse(OLLAMA_BODY) : jsonResponse({}, 404))
apply(
  makeApplyCtx({
    settings: reconcileSettings,
    providers: [{ provider: 'my-ollama', baseURL: 'http://127.0.0.1:11434/v1' }],
  }),
  { enabled: true, routes: [], injectText: 'L', selfCheck: false, provision: true },
)
await new Promise((resolve) => setTimeout(resolve, 400))
const reconcileLog = logSince(reconcileMark)
check('对账默认不写配置', reconcileUpdates === 0, `updates=${reconcileUpdates}`)
check('对账明确说「只报告，没写」', /启动对账（只报告，没写）/.test(reconcileLog))
check('对账明细点名手写 provider 与死模型数', /my-ollama 有 1 个模型后端没有/.test(reconcileLog))
check('提示里给出显式开关名', /provision\.reconcileApply: true/.test(reconcileLog))

let optInUpdates = 0
const optInSettings = {
  describe: () => [{ ns: 'llm-pi-ai', revision: 1, value: declaredProviders }],
  update: async () => {
    optInUpdates += 1
  },
}
globalThis.fetch = async (url) => (String(url).includes('11434') ? jsonResponse(OLLAMA_BODY) : jsonResponse({}, 404))
apply(
  makeApplyCtx({
    settings: optInSettings,
    providers: [{ provider: 'my-ollama', baseURL: 'http://127.0.0.1:11434/v1' }],
  }),
  { enabled: true, routes: [], injectText: 'L', selfCheck: false, provision: { reconcileApply: true } },
)
await new Promise((resolve) => setTimeout(resolve, 400))
check('provision.reconcileApply:true 时才真的写', optInUpdates === 1, `updates=${optInUpdates}`)

// ── Ollama /api/show 能力探测 ─────────────────────────────────────────────
const showCalls = []
const capsFetch = async (url, init) => {
  showCalls.push({ url: String(url), method: init?.method, body: JSON.parse(init?.body ?? '{}') })
  if (String(url) === 'http://127.0.0.1:11434/api/show' && init?.method === 'POST') {
    const model = JSON.parse(init.body).model
    if (model === 'qwen4:35b-a3b-iq2m') return jsonResponse({ capabilities: ['tools', 'thinking', 'completion'] })
    if (model === 'nomic-embed-text:latest') return jsonResponse({ capabilities: ['embedding'] })
    if (model === 'legacy:7b') return jsonResponse({})
  }
  return jsonResponse({}, 404)
}
const enriched = await probeModelCapabilities({
  baseURL: 'http://127.0.0.1:11434/v1',
  models: [{ id: 'qwen4:35b-a3b-iq2m', contextWindow: 32768 }, { id: 'nomic-embed-text:latest' }, { id: 'legacy:7b' }, { id: 'gone:1' }],
  fetchImpl: capsFetch,
  timeoutMs: 1000,
})
check('能力探测走 POST /api/show（去 /v1 后缀）', showCalls.length === 4 && showCalls.every((call) => call.url === 'http://127.0.0.1:11434/api/show' && call.method === 'POST'))
check('保留原条目的 contextWindow', enriched[0].contextWindow === 32768 && enriched[0].capabilities.join(',') === 'tools,thinking,completion')
check('embedding 标记原样带回', enriched[1].capabilities?.join(',') === 'embedding')
check('空 capabilities / 404 不改条目，保守保留', enriched[2].capabilities === undefined && enriched[2].id === 'legacy:7b' && enriched[3].capabilities === undefined)

console.log(`\n${fail === 0 ? '=== 一步到位全部通过 ===' : `=== ${fail} 项失败 ===`}`)
process.exit(fail === 0 ? 0 : 1)
