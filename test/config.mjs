/**
 * test/config.mjs — 配置 schema 的默认值必须是真正能用的值。
 *
 * 这里钉的是启动等待时间：35B 权重冷加载超过旧默认 20 秒时，launchPanel 会
 * 在模型还没开始监听之前把进程回收，面板只显示「等了 20 秒还没起来」。
 * 修改默认值时 schema、运行期兜底与面板输入框的缺省提示必须同步。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { Config, resolveConfig } from '../lib/config.js'

const defaults = resolveConfig(Config({}))
assert.equal(defaults.launchTimeout, 180, '未配置时，35B 级冷加载必须至少有两分钟量级的等待时间')
assert.equal(defaults.smokeTimeout, 60, '试跑默认值不应被顺带改掉')

const explicit = resolveConfig(Config({ launchTimeout: 420 }))
assert.equal(explicit.launchTimeout, 420, '用户自己填的等待时间必须保留，不能被新默认覆盖')

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
assert.match(client, /\['launchTimeout', '拉起后等端口（秒）', 180,/, '面板缺省提示要与 schema 默认值一致')

console.log('=== 配置默认值全部通过 ===')
