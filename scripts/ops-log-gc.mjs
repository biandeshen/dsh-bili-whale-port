/**
 * 日志清理：只删过期的那几天，不碰今天的。
 *
 *   node scripts/ops-log-gc.mjs            # 看会删什么（默认 dry）
 *   node scripts/ops-log-gc.mjs --apply    # 真删
 *   node scripts/ops-log-gc.mjs --keep=90  # 保留 90 天
 *
 * 为什么要有（2026-11-23，主人："日志也被覆盖，之前每一天行动根本就没被记录"）：
 * 启动脚本已经改成按天分文件（`cortico-YYYY-MM-DD.log`），但分出来的文件不会自己消失。
 * 这个脚本是**唯一**删除日志的地方，默认只报告；过期判断只看文件名里的日期，
 * 不看 mtime——一个被拷来拷去的旧文件不该因为 mtime 新就留下。
 */
import fs from 'node:fs'
import path from 'node:path'

const HOME = process.env.USERPROFILE || process.env.HOME || '.'
const CONTROL = process.env.XIAOYU_CONTROL_ROOT || path.join(HOME, '.dsh', 'bili-whale', 'control')
const argv = process.argv.slice(2)
const APPLY = argv.includes('--apply')
const keepArg = argv.find((a) => a.startsWith('--keep='))
const KEEP_DAYS = keepArg ? Math.max(1, Number(keepArg.split('=')[1]) || 30) : 30
const log = (...a) => console.log(...a)

const PATTERN = /^cortico-(\d{4})-(\d{2})-(\d{2})\.log$/

/** 文件名里的日期 → 当天 00:00 的本地时刻（解析失败返回 null）。 */
function dayStartOf(name) {
  const m = PATTERN.exec(name)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const t = new Date(y, mo - 1, d)
  if (t.getFullYear() !== y || t.getMonth() !== mo - 1 || t.getDate() !== d) return null
  return t
}

function main() {
  if (!fs.existsSync(CONTROL)) {
    log(`没有控制目录，什么都不用做：${CONTROL}`)
    return
  }
  const today = new Date()
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const cutoff = todayStart.getTime() - KEEP_DAYS * 86_400_000

  const all = fs.readdirSync(CONTROL).filter((n) => PATTERN.test(n))
  const doomed = []
  const kept = []
  for (const name of all) {
    const day = dayStartOf(name)
    if (!day) { kept.push({ name, why: '日期解析不了，宁可留着' }); continue }
    if (day.getTime() >= cutoff) { kept.push({ name, why: '在保留期内' }); continue }
    doomed.push(name)
  }

  log(`控制目录：${CONTROL}`)
  log(`按天日志 ${all.length} 个 · 保留 ${KEEP_DAYS} 天 · 今天 ${todayStart.toISOString().slice(0, 10)}`)
  for (const k of kept) log(`  留下 ${k.name}（${k.why}）`)
  if (!doomed.length) { log('没有过期文件。'); return }
  for (const d of doomed) {
    const p = path.join(CONTROL, d)
    const size = fs.existsSync(p) ? fs.statSync(p).size : 0
    log(`  删除 ${d}（${(size / 1024).toFixed(0)} KiB）`)
    if (APPLY) fs.unlinkSync(p)
  }
  log(APPLY ? `已删除 ${doomed.length} 个。` : `dry：加 --apply 才会真删这 ${doomed.length} 个。`)
}

main()
