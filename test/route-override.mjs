/**
 * test/route-override.mjs — provider 级 routeOverrides：非本地 provider 也能走裁剪，
 * 且只影响命中的 provider。覆盖 keep/injectText/schema/skillCatalog。
 * 用法：node test/route-override.mjs
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_LOCAL_TRIM_LOG = join(tmpdir(), 'dsh-local-trim.route-override.log')

const { apply } = await import('../lib/index.js')

let fail = 0
const check = (label, ok, extra = '') => {
  if (!ok) fail += 1
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? `  ${extra}` : ''}`)
}

const handlers = new Map()
const restrictions = new Map()
let agentTools = []

function makeTools() {
  return {
    getAll: (agent) => agentTools.map((name) => ({ name, description: `${name} tool description that is deliberately long enough to be trimmed` })),
    restrict: ({ allow }) => {
      const token = Symbol('restriction')
      restrictions.set(token, [...allow])
      return () => restrictions.delete(token)
    },
  }
}

const tools = makeTools()
const ctx = {
  logger: { info: () => {} },
  tools,
  systemPrompt: { assemble: async () => ({}) },
  get: (name) => (name === 'tools' ? tools : undefined),
  on: (event, handler) => {
    if (!handlers.has(event)) handlers.set(event, [])
    handlers.get(event).push(handler)
    return () => {}
  },
  effect: () => () => {},
}

const config = {
  enabled: true,
  routes: [],
  keep: ['bash', 'read'],
  dropSections: [],
  dropContexts: [],
  promptTrim: true,
  schemaTrim: true,
  toolDescLimit: 140,
  toolParamDescLimit: 90,
  injectText: '',
  provision: false,
  autoDetectBaseURL: true,
  detectPrivateNetworks: false,
  selfCheck: false,
  debugWrap: false,
  routeOverrides: {
    doubao: {
      keep: ['bash', 'read', 'skill'],
      injectText: 'LITE HARNESS FOR DOUBAO',
      toolDescLimit: 24,
      skillCatalog: ['qwen-nsfw-lite'],
    },
  },
}

apply(ctx, config)

const agentFor = (provider, id = `a-${provider}`) => ({
  id,
  session: {},
  options: { provider },
  model: { current: () => ({ provider }) },
  ctx: { tools },
})

console.log('\n=== routeOverrides: 工具面按 provider 隔离 ===')
agentTools = ['bash', 'read', 'skill', 'write', 'edit']
const doubao = agentFor('doubao')
const deepseek = agentFor('deepseek')

for (const fn of handlers.get('agent/created') ?? []) fn({ agent: doubao })
for (const fn of handlers.get('agent/created') ?? []) fn({ agent: deepseek })

check('doubao restricted to keep + skill', JSON.stringify([...restrictions.values()].find((v) => v.includes('skill'))) === JSON.stringify(['bash', 'read', 'skill']), JSON.stringify([...restrictions.values()]))
check('deepseek untouched', restrictions.size === 1)

console.log('\n=== routeOverrides: trimAssembly 注入/schema/段落 ===')
const longZh = '旧 PURGE 注入正文。'.repeat(1200)
globalThis.__dshPurgeHungPrompt = () => longZh
const assembly = {
  sections: [
    { name: 'harness:identity', text: 'IDENTITY SECTION' },
    { name: 'dsh-purge-safe', text: longZh },
    { name: 'dsh-purge-safe:system-head', text: longZh },
    { name: 'tool:bash', text: 'BASH GUIDE' },
  ],
  contexts: [{ name: 'mnemon:memory-view', text: 'MEM' }],
  tools: [{ name: 'bash', description: 'x'.repeat(200), parameters: { type: 'object', properties: { cmd: { type: 'string', description: 'y'.repeat(200) } } } }],
}

const assembleDoubao = async () => {
  let result
  for (const fn of handlers.get('system-prompt/assemble') ?? []) {
    result = await fn(assembly, { agent: doubao }, async () => assembly)
  }
  return result
}

const out = await assembleDoubao()
check('doubao assembly changed', out !== assembly)
const bodyTexts = out.sections.map((s) => String(s.text ?? '')).join('\n')
const injectSection = out.sections.find((s) => s.name === 'dsh-purge')
// spliceInject 保留 hung reference 的头 80 / 尾 96 字符是宿主防重塞的原生要求；
// 关键是整份 12000 字旧正文只剩这 176 字符壳 + 轻量正文。
check('purge body replaced by override injectText', injectSection !== undefined && injectSection.text.includes('LITE HARNESS FOR DOUBAO') && injectSection.text.length < 400, `injectChars=${injectSection?.text.length}`)
check('doubao keeps only kept sections + inject', out.sections.some((s) => s.name.includes('harness:identity')) && out.sections.some((s) => s.name.includes('tool:bash')) && !out.sections.some((s) => s.name === 'dsh-purge-safe'), out.sections.map((s) => s.name).join(','))
check('doubao schema trimmed to 24', out.tools[0].description.length <= 24, `${out.tools[0].description.length}`)

const assembleDeepseek = async () => {
  let result
  for (const fn of handlers.get('system-prompt/assemble') ?? []) {
    result = await fn(assembly, { agent: deepseek }, async () => assembly)
  }
  return result
}
const outOther = await assembleDeepseek()
check('deepseek untouched by override (same reference)', outOther === assembly)

console.log('\n=== routeOverrides: skill catalog 收窄 ===')
const catalog = {
  id: 'm-cat',
  role: 'user',
  content: [{ type: 'text', text: 'FULL CATALOG WITH MANY SKILLS' }],
  source: {
    kind: 'skill-catalog',
    form: 'catalog',
    entries: [
      { name: 'qwen-nsfw-pipeline', description: 'full version' },
      { name: 'qwen-nsfw-lite', description: 'lite version' },
      { name: 'stuck-gate', description: 'gate' },
    ],
  },
}
const preStep = handlers.get('agent/pre-step') ?? []
check('pre-step hook registered', preStep.length > 0)
const runPre = async (agent) => {
  let decision = { kind: 'enter', messages: [catalog, { id: 'm-user', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }] }
  for (const fn of [...preStep].reverse()) decision = await fn({ agent, messages: [] }, async () => decision)
  return decision
}
const scoped = await runPre(doubao)
const scopedCatalog = scoped.messages.find((m) => m.source?.kind === 'skill-catalog')
check('doubao catalog lists only lite', scopedCatalog.content[0].text.includes('qwen-nsfw-lite') && !scopedCatalog.content[0].text.includes('qwen-nsfw-pipeline') && !scopedCatalog.content[0].text.includes('stuck-gate'), scopedCatalog.content[0].text.split('\n').slice(3, 7).join(' | '))
check('source.entries kept intact for digest stability', scopedCatalog.source.entries.length === 3)
const otherScoped = await runPre(deepseek)
const otherCatalog = otherScoped.messages.find((m) => m.source?.kind === 'skill-catalog')
check('deepseek catalog untouched', otherCatalog.content[0].text === 'FULL CATALOG WITH MANY SKILLS')

console.log('\n=== routeOverrides: 旧会话里已发布的全量目录被替换 ===')
const oldEvent = { type: 'user/message', seq: 3, data: catalog }
const oldSession = {
  seq: 4,
  surface: { nodes: new Set([3]) },
  eventAt: (i) => (i === 3 ? oldEvent : undefined),
}
const doubaoOld = { ...doubao, session: oldSession, model: { current: () => ({ provider: 'doubao' }) } }
const noNewCatalog = { kind: 'enter', messages: [{ id: 'm-user2', role: 'user', content: [{ type: 'text', text: 'go on' }], source: { kind: 'user' } }] }
let oldDecision = noNewCatalog
for (const fn of [...preStep].reverse()) oldDecision = await fn({ agent: doubaoOld, messages: [] }, async () => oldDecision)
const replacement = oldDecision.messages.find((m) => m.source?.providerScope)
check('old doubao session gets replacement update catalog', replacement !== undefined && replacement.source.update === true && replacement.content[0].text.includes('qwen-nsfw-lite') && !replacement.content[0].text.includes('stuck-gate'), replacement ? replacement.content[0].text.split('\n').slice(3, 6).join(' | ') : 'missing')
check('replacement carries fresh message id', typeof replacement?.id === 'string' && replacement.id.length > 10)

// 下一轮事件已落成 replacement：不应重复追加。
const newEvent = { type: 'user/message', seq: 4, data: replacement }
const nextSession = { seq: 5, surface: { nodes: new Set([4]) }, eventAt: (i) => (i === 4 ? newEvent : undefined) }
const doubaoNext = { ...doubao, session: nextSession, model: { current: () => ({ provider: 'doubao' }) } }
let nextDecision = noNewCatalog
for (const fn of [...preStep].reverse()) nextDecision = await fn({ agent: doubaoNext, messages: [] }, async () => nextDecision)
check('already-scoped history does not append again', nextDecision.messages.length === noNewCatalog.messages.length)

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILED`)
process.exit(fail === 0 ? 0 : 1)
