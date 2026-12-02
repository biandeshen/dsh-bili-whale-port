/**
 * 交接笔记：把交接前的上下文压成一份可读的短文，不做 I/O。
 *
 * **为什么必须有这一份（2026-11-23，主人："压缩根本没生效"）**：
 * 小鱼从来没有实现过 `Persona.onHandoff`。于是 Core 拿到 `{ tail: null }`，
 * 只能按**物理上限**从快照尾部重建——500k 上限裁完还是 500k。
 * 线上日志实证：40 次「上下文交接完成」，每次之后 estTokens 仍是 500222 / 500606，
 * 随后 Core 判定"这个上限下没法再压"，把这把闸永久关掉
 * （`loop.ts` 的 hardLimitUnreachable），于是一路带着 500k–730k 输入去请求，直到 402。
 *
 * `context.keepRatio` 这个旋钮在两个仓里都**没有任何读取点**——它只被传进配置、
 * 现在这份是第一个真读它的地方。笔记的 token 预算 = `maxTokens × keepRatio`，
 * 交完之后 session 只剩 system 前缀 + 这份笔记 + 一句醒来话，计数真正掉下来。
 *
 * 不收的东西（照上游 cormini 的口径，删繁就简）：
 *   · system / developer 消息（它们是前缀，交接后由 Core 重新拼）
 *   · reasoning（思维链签名不回灌，回灌就是每次打穿缓存）
 *   · `head` 标记的合成开头（本来就不算持久上下文）
 *   · 上一份交接笔记本身（否则每一轮交接都在笔记里套笔记，越压越大）
 *
 * 装载顺序：**从最新往回装**，装不下就停，前面丢掉的只记条数与时间范围。
 * 这样"最近在跟什么"一定在里面，"很早以前的寒暄"自然被挤掉。
 */

/** 结构化最小形状：只认下面这几个字段，不 import 宿主类型（解耦铁律）。 */
export interface NoteItem {
  type: string
  role?: string
  content?: unknown
  name?: string
  arguments?: string
  output?: unknown
  summary?: unknown
}

export interface NoteRecord {
  item: NoteItem
  context?: {
    ts?: string
    head?: true
    blobs?: unknown[]
    frame?: { events?: Array<{ kind?: string; text?: string; ts?: string }> }
  }
}

export interface HandoffNoteOptions {
  /** 笔记正文的 token 预算。小于 1024 时按 1024 兜底——再小的笔记记不住事。 */
  budgetTokens: number
  /** 落款时刻（决定文件名与时间范围抬头） */
  now: Date
  /** 上一份交接笔记的 kind；渲染时按它跳过，避免笔记套笔记 */
  noteKind?: string
  /** 单条条目最多占多少 token；超出就截断。默认 400。 */
  perEntryTokens?: number
}

export interface HandoffNote {
  /** 投递与存档共用的正文 */
  text: string
  /** 真正收进来的条目数 */
  kept: number
  /** 因为超预算被丢掉的老条目数 */
  dropped: number
  /** 估算的 token 数（与宿主 estimateMessagesTokens 同口径） */
  tokens: number
}

const DEFAULT_NOTE_KIND = 'handoff-note'
const MIN_BUDGET = 1024
const DEFAULT_PER_ENTRY = 400

/**
 * 与宿主 `protocol/open-responses/tokens.ts` 同口径的估算：
 * CJK 0.6 token/字，其它 0.3 token/字符。
 *
 * 故意抄一份而不是 import：本包不许认识 `cortico/*`。
 * 口径若漂移，笔记预算会略偏，但不会让交接失效——**它是预算，不是判据**。
 */
export function estimateText(text: string): number {
  let cjk = 0
  let other = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x30ff) || (code >= 0xff00 && code <= 0xffef)) cjk++
    else other++
  }
  return Math.ceil(cjk * 0.6 + other * 0.3)
}

/** 逐条截断到 token 上限；截断处标出来，读的人知道后面被切了。 */
function clip(text: string, maxTokens: number): string {
  const trimmed = text.trim()
  if (!trimmed) return ''
  if (estimateText(trimmed) <= maxTokens) return trimmed
  // 按字符比例粗切再收敛：CJK 与拉丁混排时比例不同，宁可多切两轮。
  let lo = 1
  let hi = trimmed.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (estimateText(trimmed.slice(0, mid)) <= maxTokens - 8) lo = mid
    else hi = mid - 1
  }
  return trimmed.slice(0, lo).trimEnd() + '…'
}

function textOfItem(item: NoteItem): string {
  if (item.type === 'message') {
    const c = item.content
    if (typeof c === 'string') return c
    if (Array.isArray(c)) {
      return c.map((p) => {
        const part = p as { text?: string; refusal?: string }
        return part.text ?? part.refusal ?? ''
      }).join('')
    }
    return ''
  }
  if (item.type === 'function_call') return `${item.name ?? '工具'}(${item.arguments ?? ''})`
  if (item.type === 'function_call_output') {
    const o = item.output
    if (typeof o === 'string') return o
    if (o && typeof o === 'object') return JSON.stringify(o)
    return String(o ?? '')
  }
  if (item.type === 'reasoning') {
    const s = item.summary
    if (Array.isArray(s)) return s.map((x) => (x as { text?: string })?.text ?? '').join('')
    return ''
  }
  return ''
}

function stampOf(rec: NoteRecord): string | null {
  const ts = rec.context?.ts
  if (!ts) return null
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return null
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 一条记录 → 一行笔记；不值得进笔记的返回 null。 */
function lineOf(rec: NoteRecord, noteKind: string, perEntryTokens: number): string | null {
  if (rec.context?.head) return null
  const item = rec.item
  if (item.type === 'message' && (item.role === 'system' || item.role === 'developer')) return null
  if (item.type === 'reasoning') return null
  const kind = (rec.context as { kind?: string } | undefined)?.kind
  if (kind === noteKind) return null

  // 事件帧：把内部事件正文按行抽出，比整条 JSON 好读。
  const frameEvents = rec.context?.frame?.events
  if (Array.isArray(frameEvents) && frameEvents.length) {
    const body = frameEvents
      .map((e) => (e.text ?? '').trim())
      .filter(Boolean)
      .join(' / ')
    if (!body) return null
    const t = stampOf(rec)
    return `${t ? t + ' ' : ''}· ${clip(body, perEntryTokens)}`
  }

  const text = textOfItem(item).trim()
  if (!text) return null
  const t = stampOf(rec)
  const who = item.type === 'message'
    ? (item.role === 'user' ? '主人/事件' : '她')
    : (item.type === 'function_call' ? '调用' : '回执')
  return `${t ? t + ' ' : ''}· [${who}] ${clip(text, perEntryTokens)}`
}

/**
 * 把快照渲染成交接笔记。
 *
 * 从最新往回装：预算先给最近的条目，装不下就停。
 * 抬头写清时间范围与「更早的 N 条只记了数」，读的人不会以为笔记里就是全部。
 */
export function renderHandoffNote(snapshot: readonly NoteRecord[], opts: HandoffNoteOptions): HandoffNote {
  const budget = Math.max(MIN_BUDGET, Math.floor(opts.budgetTokens))
  const noteKind = opts.noteKind ?? DEFAULT_NOTE_KIND
  const perEntry = Math.max(64, Math.floor(opts.perEntryTokens ?? DEFAULT_PER_ENTRY))

  const lines: string[] = []
  let used = 0
  let kept = 0
  let oldestKept: string | null = null
  let newestKept: string | null = null
  let dropped = 0

  for (let i = snapshot.length - 1; i >= 0; i--) {
    const line = lineOf(snapshot[i], noteKind, perEntry)
    if (line === null) continue
    const cost = estimateText(line) + 1
    // 抬头本身要占预算，先留 120 token
    if (used + cost > budget - 120) {
      dropped = i + 1
      // 前面的条目全部算丢掉（含不值得进笔记的）
      let rest = 0
      for (let j = 0; j <= i; j++) if (lineOf(snapshot[j], noteKind, perEntry) !== null) rest++
      dropped = rest
      break
    }
    lines.push(line)
    used += cost
    kept++
    const t = stampOf(snapshot[i])
    if (t) {
      if (newestKept === null) newestKept = t
      oldestKept = t
    }
  }

  lines.reverse()

  const header: string[] = ['[交接笔记] 上一段上下文清空前留下的记录，按时间从早到晚。']
  if (oldestKept || newestKept) header.push(`时间范围：${oldestKept ?? '?'} → ${newestKept ?? '?'}。`)
  if (dropped > 0) header.push(`更早有 ${dropped} 条没装下，只留了这个数。`)
  if (!kept) header.push('（这一段没有可留的文字记录。）')

  const text = header.join('\n') + (lines.length ? '\n' + lines.join('\n') : '')
  return { text, kept, dropped, tokens: estimateText(text) }
}

/** 交接笔记的文件名：本地时间到分钟，够区分且好找。 */
export function handoffStamp(now: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
}
