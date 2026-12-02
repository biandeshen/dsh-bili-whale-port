/**
 * 底座（别人那个项目）的克隆、更新与扩展挂载。
 *
 *   node scripts/setup-host.mjs                 # 没有就克隆最新；有就报当前版本，不动它
 *   node scripts/setup-host.mjs --tag v0.2.17   # 克隆/切到指定 tag（稳定版）
 *   node scripts/setup-host.mjs --pull          # 已有克隆 → git pull --ff-only 拉最新
 *   node scripts/setup-host.mjs --link          # 把本仓四个扩展挂上去（建 extensions/ + pnpm install）
 *
 * 为什么是独立克隆、不是 subtree：
 * 底座是**别人的**项目，我们一行都不改。只有它是独立 git 仓，`git pull` 才是拉最新代码，
 * 冲突才只可能出在我们自己新增的扩展目录上。用 subtree 并进本仓，等于把人家 1193 个文件
 * 抄进我们的提交历史，既不是我们写的，也没法"商量着不更新"。
 *
 * 目录：`host/cortico`（`.gitignore` 里排除整棵 `host/`）。
 * 位置只认 `<仓根>/host/<名字>`，名字由 HOST_DIR 覆盖（默认 cortico）。
 *
 * ## 宿主补丁（`docs/patches/*.patch`）
 *
 * 规矩是"我们一行都不改"，但有些能力**只能改宿主**才能做到（比如"发请求之前拦一次"，
 * 宿主没给前置钩子）。这种时候走补丁，不走脏工作树：
 *
 *   node scripts/setup-host.mjs --apply-patches   # 把 docs/patches/*.patch 逐个打上去
 *   node scripts/setup-host.mjs --revert-patches  # 逐条反打（先于 --pull）
 *
 * 补丁按文件名排序打；每条先 `--check` 能打才打，打不上的**不静默跳过**：
 * 列出了名字并退出 1——那意味着宿主版本变了、补丁要人复核。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const URL = process.env.HOST_GIT_URL || 'https://github.com/Pal-AI-Lab/Cortico.git'
const DIR = path.join(REPO, 'host', process.env.HOST_DIR || 'cortico')
const PATCH_DIR = path.join(REPO, 'docs', 'patches')
const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const valueOf = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }

const EXTENSIONS = [
  'cortico-bot-xiaoyu',
  'cortico-world-bilibili',
  'cortico-world-media',
  'cortico-world-console-image',
]

function git(args, opts = {}) {
  return execFileSync('git', args, { cwd: DIR, encoding: 'utf8', stdio: opts.stdio ?? 'pipe', ...opts }).trim()
}

function run(cmd, args, cwd) {
  console.log(`$ ${cmd} ${args.join(' ')}`)
  // Windows 上 pnpm / git 是 .cmd 包装，execFileSync 不经 shell 会 ENOENT。
  execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
}

function has(rel) { return fs.existsSync(path.join(DIR, rel)) }

/** 本仓要打到宿主上的补丁，按文件名排序（序号前缀决定先后）。 */
function patches() {
  if (!fs.existsSync(PATCH_DIR)) return []
  return fs.readdirSync(PATCH_DIR).filter((n) => n.endsWith('.patch')).sort()
}

function sha256Of(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function gitApply(file, reverse) {
  // --whitespace=nowarn：宿主文件有 CRLF，别因为空白提示失败
  const args = ['apply', ...(reverse ? ['--reverse'] : []), '--whitespace=nowarn', file]
  return execFileSync('git', args, { cwd: DIR, encoding: 'utf8', stdio: 'pipe' })
}

function canApply(file, reverse) {
  try {
    execFileSync('git', ['apply', ...(reverse ? ['--reverse'] : []), '--check', '--whitespace=nowarn', file], { cwd: DIR, encoding: 'utf8', stdio: 'pipe' })
    return true
  } catch { return false }
}

/**
 * 打补丁。**打不上不静默跳过**：列出名字 + 退出 1。
 * 打不上只说明一件事——宿主换了版本，补丁要人复核，不是"跳过就好"。
 */
function applyPatches() {
  const list = patches()
  if (!list.length) { console.log('没有补丁（docs/patches/*.patch）。'); return }
  const failed = []
  for (const name of list) {
    const file = path.join(PATCH_DIR, name)
    const sha = sha256Of(file)
    if (!canApply(file, false)) {
      // 已经打过了也算正常：再打会失败，但工作树里已经有这段。用反向 check 判。
      if (canApply(file, true)) { console.log(`  已在（跳过）${name}  sha256=${sha.slice(0, 12)}`); continue }
      failed.push(name)
      console.log(`  ✗ 打不上 ${name}（宿主版本变了？）sha256=${sha}`)
      continue
    }
    gitApply(file, false)
    console.log(`  ✓ ${name}  sha256=${sha.slice(0, 12)}`)
  }
  if (failed.length) {
    console.error(`\n${failed.length} 条补丁打不上：${failed.join('、')}\n宿主可能换版本了，逐条复核后再打；不要 --pull 后再盲目重试。`)
    process.exit(1)
  }
  console.log('\n补丁打完 → node scripts/build-webui.mjs 重建扩展面板，再重启实例。')
}

function revertPatches() {
  const list = patches().reverse()
  if (!list.length) { console.log('没有补丁。'); return }
  for (const name of list) {
    const file = path.join(PATCH_DIR, name)
    if (!canApply(file, true)) { console.log(`  不在（跳过）${name}`); continue }
    gitApply(file, true)
    console.log(`  ↩ 已反打 ${name}`)
  }
  const dirty = git(['status', '--porcelain'])
  console.log(dirty ? `\n注意：仍有未提交改动：\n${dirty}` : '\n工作树已回到干净状态。')
}

function describe() {
  const tag = git(['describe', '--tags', '--always'])
  const head = git(['rev-parse', '--short', 'HEAD'])
  const date = git(['log', '-1', '--format=%ci'])
  console.log(`底座：${DIR}`)
  console.log(`  版本  ${tag}  (${head}, ${date})`)
  console.log(`  来源  ${git(['config', '--get', 'remote.origin.url'])}`)
}

function clone(tag) {
  fs.mkdirSync(path.dirname(DIR), { recursive: true })
  console.log(`克隆 ${URL} → ${DIR}${tag ? `（tag ${tag}）` : ''}`)
  run('git', ['clone', ...(tag ? ['--branch', tag, '--depth', '1'] : []), URL, DIR], REPO)
  describe()
  console.log('\n下一步：node scripts/setup-host.mjs --link')
}

function pull() {
  describe()
  const dirty = git(['status', '--porcelain'])
  if (dirty) {
    console.error(
      '\n底座里有未提交的改动。我们本来不该改它——改动如果来自 docs/patches/，先撤：\n'
      + '  node scripts/setup-host.mjs --revert-patches\n'
      + '然后 --pull，再 --apply-patches 打回来。\n\n当前改动：\n' + dirty,
    )
    process.exit(1)
  }
  run('git', ['pull', '--ff-only'], DIR)
  describe()
  console.log('\n底座代码换了 → 跑 node scripts/build-webui.mjs 重建扩展面板，再重启实例。')
}

function link() {
  if (!has('package.json')) {
    console.error(`底座不在 ${DIR}，先跑 node scripts/setup-host.mjs`)
    process.exit(2)
  }
  const ext = path.join(DIR, 'extensions')
  fs.mkdirSync(ext, { recursive: true })
  // 相对路径从 extensions/ 出发：extensions → host/cortico → host → 仓根 → packages/adapters/<n>
  const rel = (n) => `link:${path.relative(ext, path.join(REPO, 'packages', 'adapters', n)).replace(/\\/g, '/')}`
  const pkg = {
    name: 'cortico-extensions',
    private: true,
    packageManager: 'pnpm@11.28.6',
    dependencies: Object.fromEntries(EXTENSIONS.map((n) => [n, rel(n)])),
  }
  const file = path.join(ext, 'package.json')
  fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
  console.log(`写入 ${path.relative(REPO, file)}：`)
  for (const [n, v] of Object.entries(pkg.dependencies)) console.log(`  ${n}  ${v}`)
  if (!has('extensions/pnpm-workspace.yaml')) {
    fs.writeFileSync(path.join(ext, 'pnpm-workspace.yaml'), '', 'utf8')
  }
  run('pnpm', ['install'], ext)
  console.log('\n扩展已挂上。启动：node scripts/start-cortico.mjs')
}

const tag = valueOf('--tag')
if (flag('--apply-patches')) applyPatches()
else if (flag('--revert-patches')) revertPatches()
else if (flag('--link')) link()
else if (!fs.existsSync(DIR)) clone(tag)
else if (flag('--pull')) pull()
else {
  describe()
  console.log('\n未改动。--pull 拉最新；--link 重挂扩展；--apply-patches / --revert-patches 打/撤宿主补丁；--tag <v> 需先删掉现有克隆。')
}
