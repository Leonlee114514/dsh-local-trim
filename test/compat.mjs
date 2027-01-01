/**
 * test/compat.mjs — 宿主 0.2.2 ⇄ 0.3.0 的 API 形状兼容。
 *
 * 为什么要单独一份：`npm test` 里其它用例的假 ctx 都是按 0.2.2 的形状搭的
 * （`tools.schemas()` 存在、`restrict` 报 "unknown global tool"）。宿主 0.3.0
 * 把这两样都改了：
 *
 *   - `tools.schemas()` / `tools.definitions()` 从 ToolRegistry 上删除，
 *     只剩 `get` / `getAll` / `restrict` / `register` / `include`
 *     （0.2.2 lib/index.js:579/:589 → 0.3.0 src/index.ts 只有 :373/:387）。
 *   - `restrict` 的拒绝文案 global → inherited
 *     （0.2.2 lib/index.js:466 → 0.3.0 src/index.ts:293）。
 *
 * 这两条中任意一条没跟上，工具面裁剪就会**整块静默失效**：面板照样显示
 * 「工具白名单 N 项」，实际一个 restrict 都没装上。这份用例把「真的调到了
 * restrict」当成判据，而不是「没抛错」。
 *
 * 用法：node test/compat.mjs
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_LOCAL_TRIM_LOG = join(tmpdir(), 'dsh-local-trim.compat.log')

const { apply } = await import('../lib/index.js')

let fail = 0
const check = (label, ok, extra = '') => {
  if (!ok) fail += 1
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? `  ${extra}` : ''}`)
}

/** 宿主的全局工具真值表（restrict 认的那批）。 */
const HOST_GLOBAL = [
  'bash',
  'pwsh',
  'read',
  'write',
  'edit',
  'apply_patch',
  'glob',
  'grep',
  'working_directory',
  'job_output',
  'job_list',
  'job_kill',
  'todo_write',
  'present',
  'read_image',
  'web_search',
]
/** 第三方插件 scoped 注册的工具：真宿主的 restrict 守卫看不见，写进 allow 会整批拒。 */
const HOST_SCOPED = ['ego_click', 'lsp_hover', 'ops_bash']

/**
 * 造一个宿主 tools 服务。
 *
 * @param shape 'v022' = 只有 schemas()；'v030' = 只有 getAll()；'both' = 两者都有
 * @param wording restrict 拒绝时的措辞：'global'（0.2.2）或 'inherited'（0.3.0）
 */
function makeTools(shape, wording) {
  const all = [...HOST_GLOBAL, ...HOST_SCOPED]
  const calls = []
  const service = {
    get calls() {
      return calls
    },
    restrict: ({ allow }) => {
      calls.push([...allow])
      const known = new Set(HOST_GLOBAL)
      const bad = allow.filter((n) => !known.has(n))
      if (bad.length > 0) {
        const s = bad.length > 1 ? 's' : ''
        throw new Error(
          `tools.restrict() names unknown ${wording} tool${s} ${bad.map((b) => `"${b}"`).join(', ')}; ` +
            `known ${wording} tools: ${[...known].sort().join(', ')}`,
        )
      }
      return () => {}
    },
  }
  if (shape === 'v022' || shape === 'both') {
    service.schemas = () => all.map((n) => ({ name: n, description: 'x'.repeat(300), parameters: {} }))
  }
  if (shape === 'v030' || shape === 'both') {
    service.getAll = () => all.map((n) => ({ name: n, description: 'x'.repeat(300), parameters: {} }))
  }
  return service
}

/**
 * 跑一轮 apply，返回 tools 服务（看 restrict 被怎么调）与投影读取计数。
 *
 * @param opts.modelCurrent 给了就装 `agent.model.current()`（0.3.0 的正规读法）
 */
function run({ shape, wording, modelCurrent = true, withProjections = true }) {
  const tools = makeTools(shape, wording)
  const projectionReads = []
  const projections = {
    stateOf: (session, key) => {
      projectionReads.push(key)
      return { pending: undefined, lastUsed: { provider: 'local-qwen', model: 'qwen3' } }
    },
  }
  const agent = {
    id: 'compat-agent',
    session: {},
    options: { provider: 'local-qwen', model: 'qwen3' },
    ctx: { tools },
  }
  if (modelCurrent) {
    agent.model = { current: () => ({ provider: 'local-qwen', model: 'qwen3', reasoningEffort: undefined }) }
  }

  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    get: (n) => {
      if (n === 'tools') return tools
      if (n === 'agents') return { list: () => [agent] }
      if (n === 'sessionProjections' && withProjections) return projections
      return undefined
    },
    systemPrompt: { assemble: async () => ({ sections: [], contexts: [], tools: [] }) },
    on: () => () => {},
    effect: () => {},
    inject: () => {},
  }
  apply(ctx, { enabled: true, routes: ['local-qwen'], injectText: 'L', selfCheck: false, provision: false })
  return { tools, projectionReads }
}

console.log('\n=== 1. 0.3.0 形状：只有 getAll()，没有 schemas() ===')
{
  const { tools } = run({ shape: 'v030', wording: 'inherited' })
  const calls = tools.calls
  check('restrict 真的被调到了', calls.length > 0, `调用 ${calls.length} 次`)
  const allow = calls.at(-1) ?? []
  check('白名单非空', allow.length > 0, `${allow.length} 项`)
  check('scoped 名被剔掉了（否则真宿主整批拒）', !allow.some((n) => HOST_SCOPED.includes(n)), allow.join(','))
  check('全局名留下了', allow.includes('read') && allow.includes('bash'), `${allow.length} 项`)
}

console.log('\n=== 2. 0.2.2 形状：只有 schemas()（不能为了兼容新宿主而丢掉老宿主）===')
{
  const { tools } = run({ shape: 'v022', wording: 'global' })
  check('restrict 真的被调到了', tools.calls.length > 0, `调用 ${tools.calls.length} 次`)
  const allow = tools.calls.at(-1) ?? []
  check('scoped 名被剔掉了', !allow.some((n) => HOST_SCOPED.includes(n)), allow.join(','))
}

console.log('\n=== 3. 措辞兼容：global（0.2.2）与 inherited（0.3.0）都要认 ===')
{
  // 这一组刻意把「名字来源」固定成 0.2.2 的 schemas()，只换 restrict 的措辞 ——
  // 否则第 1 组那条「没有 getAll」的失败会盖住正则这条独立的破坏，测不出真相。
  for (const wording of ['global', 'inherited']) {
    const { tools } = run({ shape: 'v022', wording })
    const allow = tools.calls.at(-1) ?? []
    const scopedLeft = allow.filter((n) => HOST_SCOPED.includes(n))
    check(`${wording} 措辞：认出被拒的 scoped 名并剔掉`, scopedLeft.length === 0, scopedLeft.join(',') || '干净')
    check(`${wording} 措辞：剔完照常装白名单（不是整批放弃）`, tools.calls.length > 0 && allow.includes('read'), `调用 ${tools.calls.length} 次 / ${allow.length} 项`)
  }
  // 反向：换回 0.3.0 的取名字方式 + 老措辞，两边各自独立成立。
  const { tools } = run({ shape: 'v030', wording: 'global' })
  check('0.3.0 取名 + 老措辞：照样裁剪', tools.calls.length > 0 && (tools.calls.at(-1) ?? []).includes('read'), `调用 ${tools.calls.length} 次`)
}

console.log('\n=== 4. providerOf 走 agent.model.current()，不碰 deprecated 的 stateOf ===')
{
  const { tools, projectionReads } = run({ shape: 'v030', wording: 'inherited', modelCurrent: true })
  check('裁剪照常生效', tools.calls.length > 0, `调用 ${tools.calls.length} 次`)
  check(
    '没读 sessionProjections.stateOf（0.3.0 会刷 deprecated warn）',
    projectionReads.length === 0,
    projectionReads.length > 0 ? `读了 ${projectionReads.join(',')}` : '零读取',
  )
}

console.log('\n=== 5. agent.model 缺失时退回投影，别把本地 provider 当云端 ===')
{
  const { tools, projectionReads } = run({ shape: 'v030', wording: 'inherited', modelCurrent: false })
  check('投影被读了（兜底路径通）', projectionReads.includes('modelSelection'), projectionReads.join(',') || '零读取')
  check('仍然认成本地并裁剪', tools.calls.length > 0, `调用 ${tools.calls.length} 次`)
}

console.log('\n=== 6. 两个读法都没有时，不许假装裁过 ===')
{
  // 只有 restrict、既没有 schemas 也没有 getAll：拿不到可见名 → 不裁剪。
  // 这里要的是「不抛错、不瞎裁」，而不是硬裁。
  const { tools } = run({ shape: 'none', wording: 'inherited' })
  check('没抛异常，也没瞎裁', tools.calls.length === 0, `调用 ${tools.calls.length} 次`)
}

console.log('\n=== 7. 0.4.0：getAll 返回受限视图时，keep 扩项仍能生效 ===')
{
  // 0.4.0 的 tools.getAll(scope) 只返回通过本 scope 限制的工具，且 restrict/off 同步触发 tools/change。
  const all = [...HOST_GLOBAL]
  let restricted = null
  const handlers = []
  const fire = () => {
    for (const h of [...handlers]) h()
  }
  const stateful = {
    getAll: () => (restricted ? all.filter((n) => restricted.has(n)) : all).map((name) => ({ name, description: 'x'.repeat(300), parameters: {} })),
    restrict: ({ allow }) => {
      restricted = new Set(allow)
      fire()
      return () => {
        restricted = null
        fire()
      }
    },
  }
  const agent = {
    id: 'compat-agent',
    session: {},
    options: { provider: 'local-qwen', model: 'qwen3' },
    ctx: { tools: stateful },
    model: { current: () => ({ provider: 'local-qwen', model: 'qwen3' }) },
  }
  const ctx = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    get: (n) => (n === 'tools' ? stateful : n === 'agents' ? { list: () => [agent] } : undefined),
    systemPrompt: { assemble: async () => ({ sections: [], contexts: [], tools: [] }) },
    on: (ev, fn) => {
      if (ev === 'tools/change') handlers.push(fn)
      return () => {}
    },
    effect: () => {},
    inject: () => {},
  }
  const config = { enabled: true, routes: ['local-qwen'], keep: ['read', 'bash'], injectText: 'L', selfCheck: false, provision: false }
  apply(ctx, config)
  const snap = () => (restricted ? [...restricted].sort().join(',') : '(unrestricted)')
  check('初始只装 keep 内的工具', snap() === 'bash,read', snap())
  config.keep = ['read', 'bash', 'todo_write']
  fire()
  check('keep 新增 todo_write：受限视图下也能扩进来', (restricted ? [...restricted] : []).includes('todo_write'), snap())
  config.keep = ['read']
  fire()
  check('keep 收缩回 read', snap() === 'read', snap())
  config.keep = ['read', 'bash', 'todo_write']
  fire()
  check('再扩一次仍生效（不是一次性）', snap() === 'bash,read,todo_write', snap())
}

console.log(`\n${fail === 0 ? '=== 兼容性用例全部通过 ===' : `=== ${fail} 项失败 ===`}`)
process.exit(fail === 0 ? 0 : 1)
