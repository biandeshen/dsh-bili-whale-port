// 阶段预算跟物理窗口对齐：**走真实调用路径**（attach 假 core → onBatchEnd），不只测纯函数。
//
// 为什么要测行为而不是只测算式：现场那个 bug 是"算得对、但没人用"——
// `contextPolicy().maxTokens` 一直是 500000，算式再对也不影响它。
// 判据必须落在"这一拍到底注入了什么话 / 有没有请求交接"上。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { XiaoYuPersona, MAIN_SESSION } from '../packages/adapters/cortico-bot-xiaoyu/src/cortico-persona.ts'

/** 假 core：只实现 onBatchEnd 真正会碰到的三个口。 */
function fakeCore({ estTokens, hardTokens }) {
  const injected = []
  let handoffs = 0
  return {
    core: {
      sessionInfo: (id) => (id === MAIN_SESSION ? { id, running: 1, snapshot: [], estTokens, hardTokens } : null),
      injectInternal: (text) => { injected.push(text) },
      requestContextHandoff: () => { handoffs++; return true },
    },
    injected,
    handoffs: () => handoffs,
  }
}

/** 造一个 persona；home 用临时目录，避免碰线上数据。 */
function makePersona(context) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-'))
  const persona = new XiaoYuPersona({
    homeDir: home,
    rounds: { soft: 2, hard: 4 },
    context,
    // 不给 ownerName / memoryConfig 等可选口：它们不是这条测试的对象
  })
  return { persona, home }
}

test('本地 160k 端点：配置 500k 被压低，超软阈值时真的会提醒（以前永远不会）', () => {
  const { persona, home } = makePersona(() => ({ maxTokens: 500_000, softRatio: 0.85, keepRatio: 0.4, firstTurn: false }))
  // 物理输入上限 151,552 ≈ 160k 窗口减 8k 输出
  const { core, injected } = fakeCore({ estTokens: 140_000, hardTokens: 151_552 })
  persona.attach(core)
  persona.onBatchEnd()
  assert.equal(injected.length, 1, '140k > 151552×0.85=128,819，必须提醒')
  const text = injected[0]
  assert.match(text, /上下文压力/)
  assert.match(text, /151552|151,552/, '提醒里的预算应该是生效值，不是 500000')
  assert.doesNotMatch(text, /阶段预算 500000/, '不许把配置值当生效值写进她的提示')
  assert.match(text, /只装得下/, '压低过就要说清是被物理窗口压的')
  fs.rmSync(home, { recursive: true, force: true })
})

test('同一份配置换到 1M 端点：140k 远没到软阈值，不该提醒', () => {
  const { persona, home } = makePersona(() => ({ maxTokens: 500_000, softRatio: 0.85, keepRatio: 0.4, firstTurn: false }))
  const { core, injected } = fakeCore({ estTokens: 140_000, hardTokens: 1_040_384 })
  persona.attach(core)
  persona.onBatchEnd()
  assert.equal(injected.length, 0, '1M 端点上 140k 是正常水位')
  fs.rmSync(home, { recursive: true, force: true })
})

test('物理上限未知（hardTokens=null）：照配置走，不崩也不乱提醒', () => {
  const { persona, home } = makePersona(() => ({ maxTokens: 64_000, softRatio: 0.85, keepRatio: 0.4, firstTurn: false }))
  const { core, injected } = fakeCore({ estTokens: 10_000, hardTokens: null })
  persona.attach(core)
  persona.onBatchEnd()
  assert.equal(injected.length, 0, '10k 远低于 64k×0.85，不该提醒')
  fs.rmSync(home, { recursive: true, force: true })
})

test('连续超阈值：先提醒一次，第二次才请求交接（原来这两步的先后不能乱）', () => {
  const { persona, home } = makePersona(() => ({ maxTokens: 500_000, softRatio: 0.85, keepRatio: 0.4, firstTurn: false }))
  const { core, injected, handoffs } = fakeCore({ estTokens: 145_000, hardTokens: 151_552 })
  persona.attach(core)
  persona.onBatchEnd()
  assert.equal(injected.length, 1, '第一次只提醒')
  assert.equal(handoffs(), 0, '第一次不许直接交接')
  persona.onBatchEnd()
  assert.equal(handoffs(), 1, '第二次仍超才交接')
  fs.rmSync(home, { recursive: true, force: true })
})

test('窗口比输出上限还小（hardTokens=0）：报不可用，不按 0 预算空转也不交接', () => {
  const { persona, home } = makePersona(() => ({ maxTokens: 64_000, softRatio: 0.85, keepRatio: 0.4, firstTurn: false }))
  const { core, injected, handoffs } = fakeCore({ estTokens: 5_000, hardTokens: 0 })
  persona.attach(core)
  persona.onBatchEnd()
  assert.equal(injected.length, 0, '不可用时不该给她发"记笔记"的提示')
  assert.equal(handoffs(), 0, '不可用不是"该交接"，是"这条通道跑不了"')
  fs.rmSync(home, { recursive: true, force: true })
})
