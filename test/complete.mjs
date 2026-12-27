/**
 * test/complete.mjs — 宿主「完整段」（`complete: true`）语义下的裁剪。
 *
 * 为什么单开一份：`test/selfcheck.mjs` 的假宿主只复刻了 dsh-purge 的访问器，
 * 没有复刻宿主自己对完整段的处理。而完整段是宿主里唯一一条「瀑布说了不算」的路径：
 *
 *   0.3.0 `dsh-system-prompt/src/index.ts:806`
 *     if (completeSection !== undefined) presentation.sections = [completeSection]
 *   0.2.2 `lib/index.js:390` 同义
 *
 * 也就是说：瀑布里删掉它没用、另加一段注入也没用 —— 宿主在跑瀑布**之前**就把
 * 完整段的快照抓走了，跑完之后用它把整份 sections 覆盖掉。所以只能原地改它的正文，
 * 而且必须改在**接管层**（prompt.assemble 外层），因为接管层拿到的才是宿主最终返回值。
 *
 * 触发完整段的插件不止 dsh-purge：
 *   - dsh-purge-safe 的 minimal 预设（`lib/core.js:3823` `complete: true`）
 *   - dsh-persona 的 `complete` 配置项（安装根 `dsh-persona/lib/index.js:41`）
 *   - 任何自己 section({ complete: true }) 的第三方插件
 *
 * 红测历史：v0.6.0 在 0.3.0 原版宿主上，27K 完整段正文进、27K 出，一个字没裁；
 * 同时插件还凭空补了一个 `dsh-purge` 段，被宿主连同其余段一起丢掉，日志毫无痕迹。
 *
 * 用法：node test/complete.mjs
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_LOCAL_TRIM_LOG = join(tmpdir(), 'dsh-local-trim.complete.log')

const { apply } = await import('../lib/index.js')

let fail = 0
const check = (label, ok, extra = '') => {
  if (!ok) fail += 1
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? `  ${extra}` : ''}`)
}

const BIG = 'WHOLE PROMPT LINE. '.repeat(1400).trim() // ≈ 27K 字符

/**
 * 造一个**按 0.3.0 原版语义**工作的 prompt 对象。
 *
 * 关键：`assemble` 是访问器，getter 返回的函数内部——
 *   ① 跑 waterfall（把 handler 链串起来）
 *   ② 若存在完整段，用**瀑布前**的快照覆盖 sections
 *   ③ 把 tools 并进返回值
 * 这就是宿主 `assemble()` 的真实顺序，插件必须在这之后还能改到东西。
 */
function makeHost(sectionList, toolList, flavour = 'v030') {
  const handlers = []
  const state = { assembled: 0 }
  const prompt = {
    on(event, handler) {
      if (event === 'system-prompt/assemble') handlers.push(handler)
      return () => {}
    },
    get handlers() {
      return handlers
    },
  }
  const nativeAssemble = async () => {
    state.assembled += 1
    const snapshot = sectionList.map((s) => ({ ...s }))
    const completeSection = snapshot.find((s) => s.complete === true)
    const presentation = {
      sections: snapshot,
      contexts: [],
      variables: {},
    }
    // 串行跑瀑布（与 cordis 的 waterfall 同义：每个 handler 拿 next 取下游结果）
    let index = 0
    const next = async () => {
      const handler = handlers[index]
      index += 1
      if (handler === undefined) return presentation
      return handler(presentation, { agent: currentAgent }, next)
    }
    const transformed = await next()
    // 宿主在瀑布之后做的事，一字不改地照抄
    //
    // `systemUpdates` 用的是**瀑布之前**渲染好的 sections（0.3.0
    // dsh-system-prompt/src/index.ts:839-843：`assembleSystemAdmission(state, sections)`
    // 拿的是 renderedSections）。所以这里的替身也必须拿 snapshot 算，
    // 不能拿 transformed —— 拿 transformed 就等于把这道关偷偷放宽了。
    const rendered = snapshot.map((section) => ({
      kind: 'active',
      name: section.name,
      order: section.order,
      text: String(section.text ?? '').trim(),
      complete: section.complete === true,
    }))
    const updates = [{
      message: {
        role: 'system',
        content: rendered.map((section) => ({ type: 'text', text: section.text })),
        source: {
          kind: 'system-prompt',
          reset: true,
          sections: rendered.map((section, index) => ({ name: section.name, order: section.order, state: 'active', contentIndex: index })),
        },
      },
      intent: { surfaceOp: 'append' },
    }]
    const out = { ...transformed, tools: toolList, systemUpdates: () => updates }
    if (completeSection !== undefined) {
      // 0.2.2 的宿主在这里把 `complete` 标志弄丢了（`lib/index.js:392`
      // `completeSection = { ...assembled }`，只 spread 了 name / text / interpolate），
      // 所以它交出去的是一段**没有 complete 标志、也不是输入里同一对象**的副本。
      // 插件必须靠名字 + 「N 段被压成 1 段」认出来，否则 0.2.2 上这条路永远裁不动。
      out.sections = [flavour === 'v022' ? { name: completeSection.name, text: completeSection.text, interpolate: false } : completeSection]
    }
    return out
  }
  let currentAgent
  Object.defineProperty(prompt, 'assemble', {
    configurable: true,
    enumerable: true,
    get() {
      return nativeAssemble
    },
  })
  return {
    prompt,
    state,
    setAgent(agent) {
      currentAgent = agent
    },
  }
}

function makeCtx(prompt, tools) {
  return {
    logger: { info: () => {} },
    systemPrompt: prompt,
    get: (name) => (name === 'tools' ? tools : name === 'agents' ? { list: () => [] } : undefined),
    on: (event, handler) => {
      if (event === 'system-prompt/assemble' && typeof prompt.on === 'function') return prompt.on(event, handler)
      return () => {}
    },
    effect: () => () => {},
  }
}

const TOOLS = {
  getAll: () => [{ name: 'bash' }, { name: 'read' }],
  restrict: () => () => {},
}

const agentFor = (provider) => ({
  id: `a-${provider}`,
  session: {},
  options: { provider },
  model: { current: () => ({ provider }) },
})

// ── 场景 1：完整段 + 机器上没有 dsh-purge ────────────────────────────────
console.log('\n=== 场景 1：完整段（complete:true），没有 dsh-purge ===')
{
  delete globalThis.__dshPurgeHungPrompt
  const sections = [
    { name: 'harness:identity', order: 0, text: 'IDENTITY '.repeat(200) },
    { name: 'tool:read', order: 10, text: 'READ TOOL DOCS' },
    { name: 'tool:mindmap', order: 11, text: 'MINDMAP '.repeat(500) },
    { name: 'persona:complete', order: -200000, text: BIG, interpolate: false, complete: true },
  ]
  const host = makeHost(sections, [
    { name: 'read', description: 'D'.repeat(500), parameters: { type: 'object', properties: {} } },
  ])
  const ctx = makeCtx(host.prompt, TOOLS)
  const agent = agentFor('local-qwen')
  host.setAgent(agent)
  apply(ctx, {
    enabled: true,
    routes: ['local-qwen'],
    injectText: 'LIGHT BODY ONLY',
    schemaTrim: true,
    toolDescLimit: 40,
    toolParamDescLimit: 30,
    selfCheck: false,
    provision: false,
  })

  const out = await host.prompt.assemble({ agent, scope: agent })
  const total = out.sections.reduce((n, s) => n + String(s?.text ?? '').length, 0)

  check('宿主只留完整段（模拟正确）', out.sections.length === 1 && out.sections[0].complete === true)
  check('完整段正文被换掉', !String(out.sections[0].text).includes('WHOLE PROMPT LINE'))
  check('轻量注入进了完整段', String(out.sections[0].text).includes('LIGHT BODY ONLY'))
  check('27K 正文真的没进模型', total < BIG.length / 10, `${total} vs ${BIG.length}`)
  check('没有凭空多出 dsh-purge 段（反正会被宿主丢掉）', !out.sections.some((s) => s.name === 'dsh-purge'))
  check('完整段的名字 / order / complete 标志原样保留', out.sections[0].name === 'persona:complete' && out.sections[0].complete === true)

  // 第二道关：真正写进会话的系统消息（systemUpdates 的产物）也必须是轻量版。
  // 这一条不修的话，sections 看起来裁了 15 字符，模型照收 27K —— 比不裁更坏，
  // 因为面板会显示「已裁剪」。
  const updates = out.systemUpdates(false)
  const updateText = (updates ?? [])
    .flatMap((u) => (u?.message?.content ?? []).map((b) => String(b?.text ?? '')))
    .join('\n')
  check('写进会话的系统消息也换了（systemUpdates）', updateText.includes('LIGHT BODY ONLY'), `${updateText.length} 字符`)
  check('写进会话的系统消息里没有 27K 原文', !updateText.includes('WHOLE PROMPT LINE. '.repeat(20)), `${updateText.length} 字符`)
}

// ── 场景 2：完整段 + 装了 dsh-purge（它的 :system-head 也带同一份原文）──────
console.log('\n=== 场景 2：完整段 + dsh-purge 的 system-head 同时在场 ===')
{
  globalThis.__dshPurgeHungPrompt = () => BIG
  const sections = [
    { name: 'dsh-purge:system-head', order: -100001, text: BIG, interpolate: false },
    { name: 'harness:identity', order: 0, text: 'IDENTITY '.repeat(200) },
    { name: 'tool:read', order: 10, text: 'READ TOOL DOCS' },
    { name: 'persona:complete', order: -200000, text: BIG, interpolate: false, complete: true },
  ]
  const host = makeHost(sections, [])
  const ctx = makeCtx(host.prompt, TOOLS)
  const agent = agentFor('local-qwen')
  host.setAgent(agent)
  apply(ctx, {
    enabled: true,
    routes: ['local-qwen'],
    injectText: 'LIGHT BODY ONLY',
    schemaTrim: false,
    selfCheck: false,
    provision: false,
  })

  const out = await host.prompt.assemble({ agent, scope: agent })
  const joined = out.sections.map((s) => String(s?.text ?? '')).join('\n')
  const occurrences = joined.split('LIGHT BODY ONLY').length - 1

  check('完整段仍在（宿主语义）', out.sections.length === 1)
  // 头 80 / 尾 96 是**故意**留下的（宿主 agent-loop 拿它们做包含判定），
  // 所以不能断言「原文一个字都没有」—— 要断言的是「正文没进来」：
  // 连续 20 行原文（≈ 400 字符）不该出现在任何一段里。
  check('27K 正文没进来（只留头尾取样）', !joined.includes('WHOLE PROMPT LINE. '.repeat(20)), `${joined.length} 字符`)
  check('轻量正文只出现一次（不重复发给模型）', occurrences === 1, `出现 ${occurrences} 次`)
  check('头 80 / 尾 96 保留（宿主不会再前置全文）', joined.includes(BIG.slice(0, 80)) && joined.includes(BIG.slice(-96)))
}

// ── 场景 3：云端 provider 遇到完整段，必须一字不动 ──────────────────────
console.log('\n=== 场景 3：完整段 + 云端 provider ===')
{
  delete globalThis.__dshPurgeHungPrompt
  const sections = [
    { name: 'harness:identity', order: 0, text: 'IDENTITY '.repeat(200) },
    { name: 'persona:complete', order: -200000, text: BIG, interpolate: false, complete: true },
  ]
  const host = makeHost(sections, [])
  const ctx = makeCtx(host.prompt, TOOLS)
  const agent = agentFor('deepseek-official')
  host.setAgent(agent)
  apply(ctx, {
    enabled: true,
    routes: ['local-qwen'],
    injectText: 'LIGHT BODY ONLY',
    schemaTrim: false,
    selfCheck: false,
    provision: false,
  })

  const out = await host.prompt.assemble({ agent, scope: agent })
  check('云端完整段正文一字不动', out.sections[0].text === BIG, `${out.sections[0].text.length} 字符`)
  check('云端没有被塞进轻量正文', !out.sections[0].text.includes('LIGHT BODY ONLY'))
}

// ── 场景 4：0.2.2 语义（完整段输出丢 complete 标志）─────────────────────
console.log('\n=== 场景 4：0.2.2 语义（宿主把 complete 标志弄丢）===')
{
  delete globalThis.__dshPurgeHungPrompt
  const sections = [
    { name: 'harness:identity', order: 0, text: 'IDENTITY '.repeat(200) },
    { name: 'tool:read', order: 10, text: 'READ TOOL DOCS' },
    { name: 'persona:complete', order: -200000, text: BIG, interpolate: false, complete: true },
  ]
  const host = makeHost(sections, [], 'v022')
  const ctx = makeCtx(host.prompt, TOOLS)
  const agent = agentFor('local-qwen')
  host.setAgent(agent)
  apply(ctx, {
    enabled: true,
    routes: ['local-qwen'],
    injectText: 'LIGHT BODY ONLY',
    schemaTrim: false,
    selfCheck: false,
    provision: false,
  })

  const out = await host.prompt.assemble({ agent, scope: agent })
  const text = String(out.sections?.[0]?.text ?? '')
  check('0.2.2 上完整段只剩一段（模拟正确）', out.sections.length === 1)
  check('0.2.2 上完整段正文也被换掉', !text.includes('WHOLE PROMPT LINE. '.repeat(20)), `${text.length} 字符`)
  check('0.2.2 上轻量正文进了装配', text.includes('LIGHT BODY ONLY'))

  // 同一台机器上换成云端 provider：不能因为「上一轮记住了 persona:complete 是完整段」
  // 就把云端的 persona 前缀也换掉。
  const cloud = agentFor('deepseek-official')
  host.setAgent(cloud)
  const cloudOut = await host.prompt.assemble({ agent: cloud, scope: cloud })
  check('0.2.2 上云端不受影响', String(cloudOut.sections?.[0]?.text ?? '') === BIG, `${String(cloudOut.sections?.[0]?.text ?? '').length} 字符`)
}

// ── 场景 5：没有完整段，普通大段被删 —— 写进会话的系统消息也必须是裁过的 ──────
//
// 红测历史（2026-12-27 现场）：本地会话 `session-7143d07e` 日志写着
// `正文 39139→5151 字符（丢 33988）`，而落盘的系统消息仍是 19 块 / 39139 字符，
// 其中 `dsh-purge-safe:system-head` 32364、`dshpg-capabilities` 1624 —— 正好是
// 「丢」的那 33988。原因是旧实现只在 `completeSection !== undefined` 时才包
// `systemUpdates`，走删段分支的普通段只从 `sections` 里消失，宿主那条在瀑布之前
// 算好的系统消息里原文没人动。面板说裁了，模型照收原文。
console.log('\n=== 场景 5：无完整段，被删的段不能留在 systemUpdates 里 ===')
{
  delete globalThis.__dshPurgeHungPrompt
  const HEAD = 'PURGE SYSTEM HEAD LINE. '.repeat(1300).trim() // ≈ 32K 字符
  const CAP = 'CAPABILITIES ROW. '.repeat(95).trim()
  const sections = [
    { name: 'dsh-purge-safe:system-head', order: -100001, text: HEAD, interpolate: false },
    { name: 'harness:identity', order: 0, text: 'IDENTITY '.repeat(200) },
    { name: 'dshpg-capabilities', order: 9000, text: CAP },
  ]
  const host = makeHost(sections, [])
  const ctx = makeCtx(host.prompt, TOOLS)
  const agent = agentFor('local-qwen')
  host.setAgent(agent)
  apply(ctx, {
    enabled: true,
    routes: ['local-qwen'],
    injectText: 'LIGHT BODY ONLY',
    schemaTrim: false,
    selfCheck: false,
    provision: false,
  })

  const out = await host.prompt.assemble({ agent, scope: agent })
  const names = out.sections.map((section) => section.name)
  check('装配里没有 dsh-purge-safe:system-head', !names.includes('dsh-purge-safe:system-head'))
  check('装配里没有 dshpg-capabilities', !names.includes('dshpg-capabilities'))

  const updates = out.systemUpdates(false)
  const updateText = (updates ?? [])
    .flatMap((u) => (u?.message?.content ?? []).map((b) => String(b?.text ?? '')))
    .join('\n')
  check('写进会话的系统消息里没有 32K 原文', !updateText.includes('PURGE SYSTEM HEAD LINE. '.repeat(20)), `${updateText.length} 字符`)
  check('写进会话的系统消息里没有 capabilities 段', !updateText.includes('CAPABILITIES ROW. '.repeat(20)))
  check('注入正文进了写进会话的系统消息', updateText.includes('LIGHT BODY ONLY'))
  // 极简默认下 harness:identity 不是「没被裁的段」：除 light-inject 外的系统段全部不发。
  check('无关身份段也随极简模式从落盘消息里移除', !updateText.includes('IDENTITY '.repeat(20)))
  check('落盘系统消息只剩轻量正文（token 数很小）', updateText.trim().length < 200, `${updateText.length} 字符`)
}

// ── 场景 6：最终 tools 广告面也吃 keep 白名单（scoped 工具绕过 tools.restrict 的补救）──
console.log('\n=== 场景 6：tools 白名单在接管层过滤 scoped 泄漏 ===')
{
  delete globalThis.__dshPurgeHungPrompt
  const sections = [{ name: 'harness:identity', order: 0, text: 'IDENTITY' }]
  const advertised = [
    { name: 'read', description: 'read file', parameters: { type: 'object', properties: {} } },
    { name: 'bash', description: 'run shell', parameters: { type: 'object', properties: {} } },
    { name: 'cua_run_code', description: 'SCOPED LEAK', parameters: { type: 'object', properties: {} } },
    { name: 'terminal_open', description: 'terminal', parameters: { type: 'object', properties: {} } },
  ]
  const host = makeHost(sections, advertised)
  const ctx = makeCtx(host.prompt, TOOLS)
  const agent = agentFor('local-qwen')
  host.setAgent(agent)
  apply(ctx, {
    enabled: true,
    routes: ['local-qwen'],
    keep: ['read', 'bash'],
    injectText: 'LIGHT ONLY',
    schemaTrim: false,
    selfCheck: false,
    provision: false,
  })
  const out = await host.prompt.assemble({ agent, scope: agent })
  const names = (out.tools ?? []).map((t) => t.name)
  check('只广告 keep 里的工具', names.length === 2 && names.includes('read') && names.includes('bash'), JSON.stringify(names))
  check('scoped 的 cua_run_code 不再泄漏进请求头', !names.includes('cua_run_code'), JSON.stringify(names))
  check('terminal_open 不在白名单也不广告', !names.includes('terminal_open'), JSON.stringify(names))
}

if (fail > 0) {
  console.log(`\n=== 完整段语义：${fail} 处不合格 ===`)
  process.exitCode = 1
} else {
  console.log('\n=== 完整段语义全部通过 ===')
}
