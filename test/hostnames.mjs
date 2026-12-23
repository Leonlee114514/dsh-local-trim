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

const out = await run([['dsh-purge-safe:anchor', 18039]])
const names = out.sections.map((s) => s.name)
const texts = new Map(out.sections.map((s) => [s.name, s.text]))
check('新的 union-search:engines 被旧 free-search 配置认出并裁掉', !names.includes('union-search:engines'))
check('dsh-purge-safe:anchor 整段删掉', !names.includes('dsh-purge-safe:anchor'))
check('白名单外的 computer-use:dsh-cua 不再吞掉 17.7K', !names.includes('computer-use:dsh-cua'))
check('白名单外的 bcdp-browser 一并裁掉', !names.includes('bcdp-browser'))
check('runtime-facts 保留原文，不被换成第二份注入', texts.get('dsh-purge-safe:runtime-facts') === 'x'.repeat(836))
check('dsh-purge-safe 的原始提示词段整段删除，不留壳', !names.some((n) => n.startsWith('dsh-purge-safe') && n !== 'dsh-purge-safe:runtime-facts'))
const ownInject = out.sections.filter((s) => s.name === 'local-trim:inject' || s.name === 'dsh-purge')
check('本插件自己注入一页纸，不顶替别人的段', ownInject.length === 1 && ownInject[0].text === BODY)
check('原始 32K 注入正文一个字都不在输出里', out.sections.every((s) => !s.text.includes('HEAD-ONLY')))
check('tool:pty / pty-panel 仍按用户配置保留', names.includes('tool:pty') && names.includes('tool:pty-panel'))
check('实际 58,189 输入 + anchor → 正文 4,230', out.sections.reduce((n, s) => n + s.text.length, 0) === 4230)

const keepCua = [...(await import('../lib/defaults.js')).DEFAULT_KEEP, 'cua_run_code']
const outKeep = await run([], { keep: keepCua, dropSections: [] })
check('用户把 cua_run_code 加回白名单时，CUA 说明保留', outKeep.sections.some((s) => s.name === 'computer-use:dsh-cua'))

console.log(failed === 0 ? '=== 真实宿主段名回归全部通过 ===' : `=== 失败 ${failed} 项 ===`)
process.exit(failed === 0 ? 0 : 1)
