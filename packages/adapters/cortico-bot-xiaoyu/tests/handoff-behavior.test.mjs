/**
 * 交接的**行为**判据（不是形状判据）。
 *
 * 线上事故的形状是：交接跑了 40 次，「上下文交接完成」打了 40 行，
 * 但每次之后 estTokens 仍是 500k——**事件叫了，压缩没发生**。
 * 所以这里不看"有没有 onHandoff 方法"，而是问：
 *   ① 交完之后留下的东西，token 数是不是真的小了；
 *   ② keepRatio 改了，留下来的量跟着变（旋钮是活的，不是摆设）；
 *   ③ 交接笔记落盘了，主人能在 memory/handoffs/ 里读到。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { XiaoYuPersona } from '../src/cortico-persona.ts'
import { estimateText } from '../src/handoff-note.ts'

const LONG = '这是一段很长的上下文内容，描述她今天听了什么歌、看了什么弹幕、想了什么。'.repeat(10)

function msg(role, text, ts) {
  return {
    version: 2,
    item: { type: 'message', role, content: [{ type: 'input_text', text }] },
    context: ts ? { ts } : {},
  }
}

function bigSnapshot(n = 400) {
  const out = []
  for (let i = 0; i < n; i++) {
    const ts = new Date(Date.UTC(2026, 10, 22, 0, i)).toISOString()
    out.push(msg('user', `第 ${i} 条事件：${LONG}`, ts))
    out.push(msg('assistant', `回应第 ${i} 条：${LONG.slice(0, 300)}`, ts))
  }
  return out
}

/** 造一个只够用的 persona：不启动心跳、不连 World，只测交接这一条路。 */
function makePersona(policy) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-handoff-'))
  const persona = new XiaoYuPersona({
    homeDir: home,
    context: () => policy,
  })
  const injected = []
  persona.attach({
    injectExternal: (text, kind) => injected.push({ text, kind }),
    injectInternal: () => {},
  })
  return { persona, home, injected }
}

const sizeOf = (records) => records.reduce((a, r) => a + 8 + estimateText(JSON.stringify(r.item)), 0)

test('交接真的把计数降下来（线上那条 bug 的回归测试）', async () => {
  const { persona, injected } = makePersona({ maxTokens: 500000, softRatio: 0.85, keepRatio: 0.4, firstTurn: false })
  // 快照要比 keepRatio 预算（200k）大得多，这才测得出"压得下去"。
  // 线上事故时是 500k–730k，这里用同量级。
  const snap = bigSnapshot(1200)
  const before = sizeOf(snap)
  assert.ok(before > 450000, `前置：快照要对得上线上量级，实得 ${before}`)

  const result = await persona.onHandoff(snap, { hardTokens: 1_000_000 })

  // 新 session 的内容 = 空尾 + 一条笔记事件。这就是交接后真正留下的量。
  assert.deepEqual(result.tail, [], 'tail 必须为空，否则旧对话整段还在')
  const after = injected.reduce((a, x) => a + 8 + estimateText(JSON.stringify(x)), 0)
  assert.ok(after < before * 0.5, `交完必须显著变小：${before} → ${after}（线上是 100%）`)
  // 交完的东西必须装得进 keepRatio 预算（500000 × 0.4）里，不能又是 500k。
  assert.ok(after < 200000 * 1.1, `交完要落在 keepRatio 预算量级，实得 ${after}`)
})

test('keepRatio 是活旋钮：改它就改留下的量', async () => {
  const snap = bigSnapshot(300)

  const small = makePersona({ maxTokens: 100000, softRatio: 0.85, keepRatio: 0.1, firstTurn: false })
  const big = makePersona({ maxTokens: 100000, softRatio: 0.85, keepRatio: 0.8, firstTurn: false })

  await small.persona.onHandoff(snap, { hardTokens: 1_000_000 })
  await big.persona.onHandoff(snap, { hardTokens: 1_000_000 })

  const smallFile = path.join(small.home, 'handoffs')
  const bigFile = path.join(big.home, 'handoffs')
  const readOnly = (dir) => {
    const files = fs.readdirSync(dir)
    return fs.readFileSync(path.join(dir, files[0]), 'utf8')
  }
  const smallNote = readOnly(smallFile)
  const bigNote = readOnly(bigFile)
  assert.ok(
    estimateText(bigNote) > estimateText(smallNote) * 1.5,
    `keepRatio 0.8 的笔记必须明显大于 0.1 的：${estimateText(smallNote)} vs ${estimateText(bigNote)}`,
  )
})

test('笔记落盘到 memory/handoffs/，主人能读到', async () => {
  const { persona, home } = makePersona({ maxTokens: 200000, softRatio: 0.85, keepRatio: 0.4, firstTurn: false })
  const snap = bigSnapshot(60)
  await persona.onHandoff(snap, { hardTokens: 1_000_000 })

  const dir = path.join(home, 'handoffs')
  assert.ok(fs.existsSync(dir), 'handoffs 目录必须存在')
  const files = fs.readdirSync(dir)
  assert.equal(files.length, 1)
  assert.match(files[0], /^\d{8}-\d{6}\.md$/, '文件名要带日期')
  const body = fs.readFileSync(path.join(dir, files[0]), 'utf8')
  assert.match(body, /\[交接笔记\]/)
  assert.match(body, /第 59 条事件/, '最近的内容必须在笔记里')
})

test('笔记也作为事件投递进新 session 的第一批', async () => {
  const { persona, injected } = makePersona({ maxTokens: 200000, softRatio: 0.85, keepRatio: 0.4, firstTurn: false })
  await persona.onHandoff(bigSnapshot(40), { hardTokens: 1_000_000 })
  assert.equal(injected.length, 1, '必须投递一次')
  assert.equal(injected[0].kind, 'handoff-note')
  assert.match(injected[0].text, /\[交接笔记\]/)
})

test('物理窗口更小时，笔记预算跟着压低（本地 160k 模型不走 200k 预算）', async () => {
  // configured 500000 但物理 hardTokens 只有 150000：
  // effectiveBudget 会取小，笔记预算不该按 500000×0.4=200000 来
  const a = makePersona({ maxTokens: 500000, softRatio: 0.85, keepRatio: 0.4, firstTurn: false })
  const b = makePersona({ maxTokens: 500000, softRatio: 0.85, keepRatio: 0.4, firstTurn: false })
  const snap = bigSnapshot(500)
  await a.persona.onHandoff(snap, { hardTokens: 1_000_000 })
  await b.persona.onHandoff(snap, { hardTokens: 150_000 })
  const sizeOfDir = (dir) => estimateText(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'))
  const wide = sizeOfDir(path.join(a.home, 'handoffs'))
  const narrow = sizeOfDir(path.join(b.home, 'handoffs'))
  assert.ok(narrow < wide, `物理窗口小的那个笔记必须更小：${wide} vs ${narrow}`)
})

test('渲染失败也不能变成"不交接"（兜底交空尾）', async () => {
  const { persona } = makePersona({ maxTokens: 200000, softRatio: 0.85, keepRatio: 0.4, firstTurn: false })
  // 传一个会让渲染里 textOfItem 炸的形状：context.frame 是数字
  const evil = [{ version: 2, item: { type: 'message', role: 'user', content: 123 }, context: { frame: 5 } }]
  const result = await persona.onHandoff(evil, { hardTokens: 1_000_000 })
  assert.deepEqual(result.tail, [], '不管渲染成不成，旧上下文都不留')
})
