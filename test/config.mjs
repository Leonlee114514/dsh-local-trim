/**
 * test/config.mjs — 默认值必须是「在别人机器上也成立」的值。
 *
 * 钉四件事：
 *   1. 启动等待时间：35B 权重冷加载超过旧默认 20 秒时，launchPanel 会在模型还没
 *      开始监听之前把进程回收，面板只显示「等了 20 秒还没起来」。
 *   2. 私网默认不算本地：公司网 / VPN 上挂着别人家的云端网关，误裁直接毁请求。
 *   3. 数据目录跟随 DSH_HOME：写死 ~/.dsh 会让隔离环境里的日志与轻量注入静默落到
 *      另一个地方，用户在自己指定的目录里既找不到日志、也改不动注入。
 *   4. 内置注入正文只点名「这个 agent 真看得见的工具」：白名单里的幽灵工具名
 *      （`working_directory`）会被模型当成真的，反复调用、反复失败。
 *
 * 环境必须在 import 之前设好 —— defaults.js 里那几个路径常量是模块级求值的。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const probeHome = process.env.DSH_LOCAL_TRIM_CONFIG_PROBE || join(tmpdir(), 'dsh-local-trim-config-probe')
process.env.DSH_HOME = probeHome
process.env.DSH_LOCAL_TRIM_LOG = join(probeHome, 'local-llm', 'local-trim.log')

const { Config, resolveConfig } = await import('../lib/config.js')
const { LIGHT_INJECT_PATH, LOCAL_LLM_DIR, LOG_PATH } = await import('../lib/defaults.js')

const defaults = resolveConfig(Config({}))
assert.equal(defaults.launchTimeout, 180, '未配置时，35B 级冷加载必须至少有两分钟量级的等待时间')
assert.equal(defaults.smokeTimeout, 60, '试跑默认值不应被顺带改掉')
assert.equal(defaults.detectPrivateNetworks, false, '私网默认不算本地：漏裁只少省一点，误裁直接毁请求')

const explicit = resolveConfig(Config({ launchTimeout: 420, detectPrivateNetworks: true }))
assert.equal(explicit.launchTimeout, 420, '用户自己填的等待时间必须保留，不能被新默认覆盖')
assert.equal(explicit.detectPrivateNetworks, true, '用户显式打开私网识别时不能被默认值压回去')

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
assert.match(client, /\['launchTimeout', '拉起后等端口（秒）', 180,/, '面板缺省提示要与 schema 默认值一致')
assert.match(client, /\['detectPrivateNetworks', '[^']+', false\]/, '面板开关的缺省值必须与 schema 一致')

// [P2-b-2026-12-24] DSH_HOME 换了，日志与注入正文就得跟着走。
assert.equal(LOCAL_LLM_DIR, join(probeHome, 'local-llm'), '数据目录必须跟着 DSH_HOME 走')
assert.equal(LIGHT_INJECT_PATH, join(probeHome, 'local-llm', 'light-inject.md'))
assert.equal(LOG_PATH, join(probeHome, 'local-llm', 'local-trim.log'))

// [P2-a-2026-12-24] 内置注入正文只点名当前 agent 真正可见的工具。
// 探针目录里没有 light-inject.md，走的就是内置渲染这条路。
const { apply } = await import('../lib/index.js')
const handlers = []
const ctxStub = {
  logger: { info: () => {} },
  get: (name) => (name === 'llm' ? { listConfigurableProviders: () => [] } : undefined),
  effect: () => () => {},
  inject: () => {},
  on: (event, handler) => {
    handlers.push({ event, handler })
    return () => {}
  },
}
apply(ctxStub, { routes: ['local-x'], schemaTrim: false, selfCheck: false, provision: false })
const assemble = handlers.find((item) => item.event === 'system-prompt/assemble')?.handler
assert.equal(typeof assemble, 'function', 'assemble 瀑布必须注册上')

// 只注册三件：keep 里的 working_directory / pwsh / glob 之类这台机器上没有。
const visible = ['bash', 'read', 'todo_write']
const agent = {
  id: 'agent-config-probe',
  options: { provider: 'local-x' },
  ctx: { tools: { getAll: () => visible.map((name) => ({ name })), restrict: () => () => {} } },
}
const makeAssembly = () => ({
  sections: [{ name: 'harness:identity', text: 'identity', order: 0, interpolate: false }],
  contexts: [],
  tools: [],
})
const input = makeAssembly()
const out = await assemble(input, { agent }, async () => input)
const body = out.sections.map((section) => String(section?.text ?? '')).join('\n')
assert.equal(body.includes('working_directory'), false, '注入正文不许点名当前 agent 根本没有的工具')
assert.equal(body.includes('pwsh'), false, 'keep 里有、但平台没注册的工具也不许点名')
assert.equal(body.includes('apply_patch'), false, '同理，visible 里没有的一律不出现')
for (const name of visible) {
  assert.ok(body.includes(`\`${name}\``), `${name} 是真能用的工具，必须留在注入正文里`)
}

// 拿不到可见集时（面板 / 自检没有 agent）退回配置 keep，不能渲染成「没有保留任何工具」。
const bare = makeAssembly()
const bareOut = await assemble(bare, { agent: { id: 'no-tools', options: { provider: 'local-x' } } }, async () => bare)
const bareBody = bareOut.sections.map((section) => String(section?.text ?? '')).join('\n')
assert.ok(bareBody.includes('`read`'), '没有可见集时退回 keep，而不是把工具段清空')

console.log('=== 配置默认值全部通过 ===')
