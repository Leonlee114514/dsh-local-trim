// 真实宿主段名回归：dsh-purge-safe 2.0.5 + dsh 0.3.0-rc.4 的装配里，
// 旧配置仍应识别 union-search / anchor，工具白名单外的 CUA 说明应被裁掉。
import { tmpdir } from 'node:os'
import { join } from 'node:path'
process.env.DSH_LOCAL_TRIM_LOG = join(tmpdir(), 'dsh-local-trim.hostnames.log')
const { apply } = await import('../lib/index.js')

let failed = 0
const check = (label, ok) => {
  if (!ok) failed += 1
  console.log(`  ${ok ? '✓' : '✗'} ${label}`)
}

// 2026-12-23 实机日志里那份 58,189 字符装配的段名与逐段长度。
const REAL = [
  ['dsh-purge-safe:system-head', 32364],
  ['bcdp-browser', 309],
  ['union-search:engines', 1700],
  ['context:file-reference', 407],
  ['tool:pwsh-runtime', 92],
  ['tool:read', 160],
  ['tool:write', 92],
  ['tool:edit', 83],
  ['tool:glob', 71],
  ['tool:grep', 129],
  ['tool:jobs', 382],
  ['tool:pty', 308],
  ['tool:pty-panel', 990],
  ['tool:web_search', 215],
  ['tool:web_fetch', 150],
  ['computer-use:dsh-cua', 17701],
  ['mcp-resource-servers', 162],
  ['mcp:nvidia-app', 69],
  ['deployment:persona-suffix', 79],
  ['dsh-purge-safe:runtime-facts', 836],
  ['dshpg-capabilities', 1624],
]

// 用户 profile 里实际保存的旧名单（自定义过，migrateLegacyList 不会重写）。
const SAVED = [
  'tool:mindmap', 'free-search:engines', 'dsh-purge:anchor', 'dshpg-capabilities', 'mnemon:routing',
  'plugin:dsh-imagegen', 'ui:deliverable-file-references', 'app:web-surface', 'tool:goal',
  'tool:ralph', 'tool:workflow', 'tool:session-query', 'dsh-excel-chat:interaction', 'harness:source',
]
const BODY = 'LIGHT'

function run(extra, overrides = {}) {
  const calls = []
  const ctx = {
    logger: { info: () => {} },
    get(name) {
      if (name === 'llm') return { listConfigurableProviders: () => [] }
      return undefined
    },
    effect: () => () => {},
    on(event, handler) {
      calls.push({ event, handler })
      return () => {}
    },
  }
  apply(ctx, {
    routes: ['local-llamacpp'], injectText: BODY, schemaTrim: false, selfCheck: false, provision: false,
    dropSections: SAVED, ...overrides,
  })
  const handler = calls.find((c) => c.event === 'system-prompt/assemble')?.handler
  if (typeof handler !== 'function') throw new Error('assemble handler missing')
  const agent = { id: 'a', options: { provider: 'local-llamacpp' }, ctx: { tools: { restrict: () => () => {}, schemas: () => [] } } }
  const assembly = {
    sections: [...REAL, ...extra].map(([name, size], order) => ({
      name, order, interpolate: false,
      text: String(size).length !== 1 ? (name === 'dsh-purge-safe:system-head' ? 'HEAD-ONLY' + 'x'.repeat(size - 9) : 'x'.repeat(size)) : name,
    })),
    contexts: [], tools: [],
  }
  return handler(assembly, { agent }, async () => assembly).then((out) => out)
}

// 默认极简：本地模型只看到 light-inject 这一段，其余全不发。
const out = await run([['dsh-purge-safe:anchor', 18039]])
const names = out.sections.map((s) => s.name)
const ownInject = out.sections.filter((s) => s.name === 'local-trim:inject' || s.name === 'dsh-purge')
check('极简默认只留本插件注入段', out.sections.length === 1 && ownInject.length === 1 && ownInject[0].text === BODY)
check('原始 32K 注入 / anchor / CUA / 浏览器说明全部不进模型', out.sections.every((s) => !s.text.includes('HEAD-ONLY') && s.text.length < 50))
check('runtime-facts 等宿主运行时说明一并裁掉（只靠 runtime-context 消息）', !names.includes('dsh-purge-safe:runtime-facts'))
check('工具说明段不再随 keep 保留（工具 schema 独立下发）', !names.includes('tool:pty') && !names.includes('computer-use:dsh-cua'))

// 显式关闭极简时，旧的按名单选择性裁剪行为保留：runtime-facts / pty 仍按用户配置保留。
const legacy = await run([['dsh-purge-safe:anchor', 18039]], { minimalPrompt: false })
const legacyNames = legacy.sections.map((s) => s.name)
const legacyTexts = new Map(legacy.sections.map((s) => [s.name, s.text]))
check('legacy: union-search:engines 被旧 free-search 配置认出并裁掉', !legacyNames.includes('union-search:engines'))
check('legacy: dsh-purge-safe:anchor 整段删掉', !legacyNames.includes('dsh-purge-safe:anchor'))
check('legacy: 白名单外的 computer-use:dsh-cua 不再吞掉 17.7K', !legacyNames.includes('computer-use:dsh-cua'))
check('legacy: 白名单外的 bcdp-browser 一并裁掉', !legacyNames.includes('bcdp-browser'))
check('legacy: runtime-facts 保留原文，不被换成第二份注入', legacyTexts.get('dsh-purge-safe:runtime-facts') === 'x'.repeat(836))
check('legacy: dsh-purge-safe 的原始提示词段整段删除，不留壳', !legacyNames.some((n) => n.startsWith('dsh-purge-safe') && n !== 'dsh-purge-safe:runtime-facts'))
const legacyInject = legacy.sections.filter((s) => s.name === 'local-trim:inject' || s.name === 'dsh-purge')
check('legacy: 本插件自己注入一页纸，不顶替别人的段', legacyInject.length === 1 && legacyInject[0].text === BODY)
check('legacy: 原始 32K 注入正文一个字都不在输出里', legacy.sections.every((s) => !s.text.includes('HEAD-ONLY')))
check('legacy: tool:pty / pty-panel 仍按用户配置保留', legacyNames.includes('tool:pty') && legacyNames.includes('tool:pty-panel'))
check('legacy: 实际 58,189 输入 + anchor → 正文 4,230', legacy.sections.reduce((n, s) => n + s.text.length, 0) === 4230)

const keepCua = [...(await import('../lib/defaults.js')).DEFAULT_KEEP, 'cua_run_code']
const outKeep = await run([], { keep: keepCua, dropSections: [], minimalPrompt: false })
check('legacy: 用户把 cua_run_code 加回白名单时，CUA 说明保留', outKeep.sections.some((s) => s.name === 'computer-use:dsh-cua'))

console.log(failed === 0 ? '=== 真实宿主段名回归全部通过 ===' : `=== 失败 ${failed} 项 ===`)
process.exit(failed === 0 ? 0 : 1)
