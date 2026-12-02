/**
 * 交接笔记的判据：**压得下去**。
 *
 * 这不是"渲染得漂亮"的测试。2026-11-23 线上事故的根因是交接后计数不降，
 * 所以这里每条都在问同一个问题：给定一份大快照，笔记是不是显著小于快照，
 * 并且最近的消息一定在里面。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderHandoffNote, estimateText, handoffStamp } from '../src/handoff-note.ts'

const LONG = '这是一段很长的上下文内容，描述她今天听了什么歌、看了什么弹幕、想了什么。'.repeat(12)

function msg(role, text, ts) {
  return {
    item: { type: 'message', role, content: [{ type: 'input_text', text }] },
    context: ts ? { ts } : {},
  }
}

function call(name, args, ts) {
  return {
    item: { type: 'function_call', name, arguments: args, call_id: 'c1' },
    context: ts ? { ts } : {},
  }
}

/** 造一份"线上那种"快照：几百条，每条几百 token。 */
function bigSnapshot(n = 200) {
  const out = []
  for (let i = 0; i < n; i++) {
    const ts = new Date(Date.UTC(2026, 10, 22, 0, i)).toISOString()
    out.push(msg('user', `第 ${i} 条事件：${LONG}`, ts))
    out.push(call('bili_feed', JSON.stringify({ page: i, note: LONG.slice(0, 120) }), ts))
    out.push(msg('assistant', `回应第 ${i} 条：${LONG.slice(0, 200)}`, ts))
  }
  return out
}

test('大快照：笔记远小于原文（压缩必须真的发生）', () => {
  const snap = bigSnapshot(200)
  const before = snap.reduce((a, r) => a + 8 + estimateText(JSON.stringify(r.item)), 0)
  const note = renderHandoffNote(snap, { budgetTokens: 8000, now: new Date() })
  assert.ok(before > 100000, `前置：快照本身要大，实得 ${before}`)
  assert.ok(note.tokens <= 8200, `笔记要装进预算，实得 ${note.tokens}`)
  assert.ok(note.tokens < before * 0.1, `笔记必须压到原文 10% 以下，实得 ${(note.tokens / before * 100).toFixed(1)}%`)
})

test('线上同规模（50 万 token）：交完真的掉到预算内', () => {
  // 线上事故当天的读数：estTokens 500222，keepRatio 0.4，maxTokens 500000
  // → 笔记预算 200000；交完计数应落在预算量级，而不是又一次 500k。
  const snap = bigSnapshot(900)
  const before = snap.reduce((a, r) => a + 8 + estimateText(JSON.stringify(r.item)), 0)
  assert.ok(before > 400000, `前置：要对得上线上量级，实得 ${before}`)
  const note = renderHandoffNote(snap, { budgetTokens: 200000, now: new Date() })
  assert.ok(note.tokens <= 202000, `笔记要装进 200k 预算，实得 ${note.tokens}`)
  assert.ok(note.tokens < before * 0.5, `交完必须显著变小：${before} → ${note.tokens}`)
  // 装不下时丢的是老的，最近的在，且顺序是从早到晚。
  assert.match(note.text, /第 899 条事件/, '最近一条必须在')
  assert.ok(note.dropped > 0, '400k+ 压到 200k 必然丢老的')
})

test('最近的东西一定在笔记里（不能只留最老的）', () => {
  const snap = bigSnapshot(50)
  const note = renderHandoffNote(snap, { budgetTokens: 3000, now: new Date() })
  assert.match(note.text, /第 49 条事件/, '最后一条事件必须在')
  assert.doesNotMatch(note.text, /第 0 条事件/, '最老的不该挤掉最近的')
})

test('丢掉的条目数量写清楚（不假装全在）', () => {
  const snap = bigSnapshot(100)
  const note = renderHandoffNote(snap, { budgetTokens: 2000, now: new Date() })
  assert.ok(note.dropped > 0, '预算小的时候必然有丢的')
  assert.match(note.text, new RegExp(`更早有 ${note.dropped} 条`))
})

test('system / reasoning / head 不进笔记', () => {
  const snap = [
    { item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: 'SYSTEM_PREFIX_MARKER' }] }, context: {} },
    { item: { type: 'reasoning', summary: [{ text: 'THINKING_MARKER' }] }, context: {} },
    { item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'HEAD_MARKER' }] }, context: { head: true } },
    msg('user', '真的内容', new Date().toISOString()),
  ]
  const note = renderHandoffNote(snap, { budgetTokens: 4096, now: new Date() })
  assert.doesNotMatch(note.text, /SYSTEM_PREFIX_MARKER/)
  assert.doesNotMatch(note.text, /THINKING_MARKER/)
  assert.doesNotMatch(note.text, /HEAD_MARKER/)
  assert.match(note.text, /真的内容/)
})

test('笔记不套笔记（上一份 handoff-note 被跳过）', () => {
  const snap = [
    { item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'OLD_NOTE_BODY' }] }, context: { kind: 'handoff-note' } },
    msg('user', '新一轮内容', new Date().toISOString()),
  ]
  const note = renderHandoffNote(snap, { budgetTokens: 4096, now: new Date() })
  assert.doesNotMatch(note.text, /OLD_NOTE_BODY/)
  assert.match(note.text, /新一轮内容/)
})

test('预算极小也不炸，且给出下限', () => {
  const snap = bigSnapshot(10)
  const note = renderHandoffNote(snap, { budgetTokens: 1, now: new Date() })
  assert.ok(note.tokens > 0)
  assert.ok(note.text.startsWith('[交接笔记]'))
})

test('空快照给出可读的说明，而不是空字符串', () => {
  const note = renderHandoffNote([], { budgetTokens: 4096, now: new Date() })
  assert.match(note.text, /没有可留的文字记录/)
  assert.equal(note.kept, 0)
})

test('单条超长被截断，而不是整份笔记被一条吃光', () => {
  const snap = [
    msg('user', 'X'.repeat(20000), new Date().toISOString()),
    msg('assistant', '后面的内容必须还在', new Date().toISOString()),
  ]
  const note = renderHandoffNote(snap, { budgetTokens: 3000, now: new Date(), perEntryTokens: 200 })
  assert.match(note.text, /后面的内容必须还在/)
  assert.ok(note.tokens < 3500)
})

test('时间范围抬头与文件名戳', () => {
  const snap = [
    msg('user', '早', '2026-11-22T01:00:00.000Z'),
    msg('assistant', '晚', '2026-11-22T05:00:00.000Z'),
  ]
  const note = renderHandoffNote(snap, { budgetTokens: 4096, now: new Date() })
  assert.match(note.text, /时间范围/)
  assert.match(handoffStamp(new Date('2026-11-23T04:05:06')), /^\d{8}-\d{6}$/)
})
