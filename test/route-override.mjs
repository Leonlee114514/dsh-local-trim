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
  // 不写 keepInjectedKinds：本地必须走内置默认白名单 [time-context, runtime-context]。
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
      // 没有自己的 keepInjectedKinds：非本地的显式 override 不套本地白名单，老行为不变。
    },
    // 远端但要自定义注入策略：必须自己点名 keepInjectedKinds 才启用（替换默认，不是追加）。
    'custom-remote': { keepInjectedKinds: ['skill-catalog'] },
    // 老用户想完全保留以前「所有注入都放行」的行为：一个 * 退出白名单。
    'legacy-remote': { keepInjectedKinds: ['*'] },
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

console.log('\n=== keepInjectedKinds: 本地默认白名单，只放行 time/runtime，交互消息保留 ===')
{
  const local = agentFor('local-llamacpp')
  const injected = [
    { id: 'm-inst', role: 'user', content: [{ type: 'text', text: 'AGENTS BIG' }], source: { kind: 'agent-instructions', form: 'instructions' } },
    { id: 'm-skill', role: 'user', content: [{ type: 'text', text: 'CATALOG BIG' }], source: { kind: 'skill-catalog', form: 'catalog' } },
    { id: 'm-time', role: 'user', content: [{ type: 'text', text: 'TIME' }], source: { kind: 'time-context', form: 'snapshot' } },
    { id: 'm-mn-instr', role: 'user', content: [{ type: 'text', text: 'MNEMON ROUTING' }], source: { kind: 'dsh-mnemon', form: 'instructions' } },
    { id: 'm-mn-snap', role: 'user', content: [{ type: 'text', text: 'MNEMON SNAPSHOT' }], source: { kind: 'dsh-mnemon', form: 'memory-snapshot' } },
    { id: 'm-runtime', role: 'user', content: [{ type: 'text', text: 'RUNTIME' }], source: { kind: 'runtime-context', form: 'snapshot' } },
    // 第三方/未知插件注入：没在名单里就必须丢。
    { id: 'm-debug', role: 'user', content: [{ type: 'text', text: 'DEBUG NUDGE' }], source: { kind: 'dsh-better-debug' } },
    { id: 'm-future', role: 'user', content: [{ type: 'text', text: 'FUTURE PLUGIN' }], source: { kind: 'some-future-plugin', form: 'snapshot' } },
    { id: 'm-spine', role: 'user', content: [{ type: 'text', text: 'SPINE CHECKPOINT' }], source: { kind: 'spine-checkpoint' } },
    { id: 'm-heartbeat', role: 'user', content: [{ type: 'text', text: 'HEARTBEAT' }], source: { kind: 'heartbeat', form: 'snapshot' } },
    // 以下不是自动背景注入：真实用户输入 / 事件通知 / agent 间通信 / 显式触发，必须保留。
    { id: 'm-user', role: 'user', content: [{ type: 'text', text: '你好' }], source: { kind: 'user' } },
    { id: 'm-jobs', role: 'user', content: [{ type: 'text', text: 'JOB DONE' }], source: { kind: 'tool-jobs', form: 'notice', summary: 'job done' } },
    { id: 'm-agent', role: 'user', content: [{ type: 'text', text: 'FROM AGENT' }], source: { kind: 'agent-message', form: 'relay' } },
    { id: 'm-skillcall', role: 'user', content: [{ type: 'text', text: 'LOADED SKILL BODY' }], source: { kind: 'skill-invocation' } },
    { id: 'm-ptc', role: 'user', content: [{ type: 'text', text: 'PTC RESET NOTICE' }], source: { kind: 'ptc-mode' } },
    { id: 'm-approval', role: 'user', content: [{ type: 'text', text: 'APPROVED' }], source: { kind: 'user-approval' } },
    // 0.4.0-rc.2 三类不带 form 的功能性消息，本地路由也必须保留。
    { id: 'm-question', role: 'user', content: [{ type: 'text', text: 'ANSWER' }], source: { kind: 'user-question-reply' } },
    { id: 'm-schedule', role: 'user', content: [{ type: 'text', text: 'SCHEDULE FIRED' }], source: { kind: 'schedule' } },
    { id: 'm-resume', role: 'user', content: [{ type: 'text', text: 'RESUME' }], source: { kind: 'session-auto-resume' } },
  ]
  const run = async (agent) => {
    let decision = { kind: 'enter', messages: [...injected] }
    for (const fn of [...preStep].reverse()) decision = await fn({ agent, messages: [] }, async () => decision)
    return decision
  }
  const expected = ['time-context', 'runtime-context', 'user', 'tool-jobs', 'agent-message', 'skill-invocation', 'ptc-mode', 'user-approval', 'user-question-reply', 'schedule', 'session-auto-resume']
  const out = await run(local)
  const kinds = out.messages.map((m) => m.source?.kind)
  check('默认白名单：本地只留 time-context / runtime-context + 交互消息', JSON.stringify(kinds) === JSON.stringify(expected), JSON.stringify(kinds))
  check('第三方 / 未知注入全部丢弃（better-debug / future / spine / heartbeat）', !['dsh-better-debug', 'some-future-plugin', 'spine-checkpoint', 'heartbeat'].some((k) => kinds.includes(k)))
  check('保留的消息是原对象（不改正文）', out.messages.every((m) => injected.includes(m)))
  const autoLocalOut = await run(agentFor('local-qwen'))
  check('未写 routeOverrides 的本地 provider 也默认套白名单', JSON.stringify(autoLocalOut.messages.map((m) => m.source?.kind)) === JSON.stringify(expected))
  const cloudOut = await run(deepseek)
  check('普通云端 provider 一条都不删', cloudOut.messages.length === injected.length && cloudOut.messages.every((m, i) => m === injected[i]), `${cloudOut.messages.length}/${injected.length}`)
  const doubaoOut = await run(doubao)
  check('非本地显式 override 没写策略：老行为不变，一条不删', doubaoOut.messages.length === injected.length, `${doubaoOut.messages.length}/${injected.length}`)
  const customOut = await run(agentFor('custom-remote'))
  const customKinds = customOut.messages.map((m) => m.source?.kind)
  check('显式 override [skill-catalog] 替换默认：只额外放行 skill-catalog', customKinds.includes('skill-catalog') && !customKinds.includes('time-context') && !customKinds.includes('dsh-mnemon') && customKinds.includes('user'), JSON.stringify(customKinds))
  const legacyOut = await run(agentFor('legacy-remote'))
  check("显式 override ['*'] 全部放行（老用户退出白名单）", legacyOut.messages.length === injected.length, `${legacyOut.messages.length}/${injected.length}`)
}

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
