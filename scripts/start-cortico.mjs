/**
 * 单实例启动器：node scripts/start-cortico.mjs
 * - pid 文件：~/.dsh/bili-whale/control/cortico.pid
 * - 已在跑 → 只调 /api/run/resume，不再开第二个
 * - 没在跑 → 起 OFM 代理（如需）+ Cortico（detached，日志落 control/cortico-YYYY-MM-DD.log）+ 写 pid + 等健康 + resume
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { hostRoot } from './lib/host-root.mjs'

const HOME = process.env.USERPROFILE || process.env.HOME || '.'
const CONTROL = path.join(HOME, '.dsh', 'bili-whale', 'control')
const PID_FILE = path.join(CONTROL, 'cortico.pid')
// 日志文件：下面 logFileFor() 按天给（cortico-YYYY-MM-DD.log），这里不再有一个固定的单文件名。
// live 的代码树、部署树、bot 名是**三条成对**的线（2026-11-04 切换后校准）：
//   代码 = Cortico-up（reanchor/replay 那条线，扩展 link-install 在这）
//   部署 = ~/.xiaoyu-home（新家：她的 memory/session/config/workspace 都在这，deployment.json 里 bot=xiaoyu）
//   bot  = xiaoyu（新架构人格：cortico-bot-xiaoyu + 四个能力包）
// 少一条就会起出"新代码配旧数据"或"旧 bot 配新数据"的实例——今天 12:53 就误起过一次
// 回滚点（cormini 人格 + 旧数据）2026-11-12 搬到 ~/.xiaoyu-home/rollback/deployments/，不再依赖第二宿主克隆：
//   CORTICO_HOME=C:/Users/Administrator/.xiaoyu-home/rollback/deployments CORTICO_BOT=mybot node scripts/start-cortico.mjs
// 代码树仍用 live 那棵（cormini 包在 bots/cormini，已只读验证能被当前宿主装载）。
// 但回滚配置里的 selfkit 世界来自扩展包，宿主现在没装 —— 不补装那一格会报「不可用」（不致命，能力缺一块）。
// 完整回滚计划（数据在哪、补装哪几个包、哪几步没验证过）见 docs/specs/10-control-surface.md；注释不是回滚计划。
const DEPLOY_ROOT = process.env.CORTICO_HOME || path.join(HOME, '.xiaoyu-home')
const BOT = process.env.CORTICO_BOT || 'xiaoyu'
const PROXY = path.join(HOME, '.dsh', 'ofm-go-proxy', 'proxy.mjs')
const NODE = process.platform === 'win32' ? 'C:/Program Files/nodejs/node.exe' : process.execPath

fs.mkdirSync(CONTROL, { recursive: true })

const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
/**
 * 本机装了 SteamCommunity 302：它用 hosts 把 GitHub 系域名指到 127.0.0.1:443，并用自己的根证书签发
 * （根证书已在 Windows 信任库里）。Node 默认不读系统证书库，所以扩展市场与 npm 会报
 * UNABLE_TO_GET_ISSUER_CERT_LOCALLY —— 挂代理也解决不了（代理没开时 hosts 仍然生效）。
 * `--use-system-ca` 让 Node 读系统信任库，用不用 Clash 都能出网；该参数是 Node 22.15/23 起才有。
 */
function systemCaFlags(version = process.versions.node) {
  const [major, minor] = String(version).split('.').map(Number)
  return major >= 24 || (major === 23) || (major === 22 && minor >= 15) ? ['--use-system-ca'] : []
}
if (process.argv.includes('--print-flags')) { console.log(systemCaFlags().join(' ')); process.exit(0) }
const CA_FLAGS = systemCaFlags()
const health = async (ms = 1500) => {
  try { const r = await fetch('http://127.0.0.1:7799/', { signal: AbortSignal.timeout(ms) }); return r.ok } catch { return false }
}
const resume = async () => {
  try { await fetch('http://127.0.0.1:7799/api/run/resume', { method: 'POST', signal: AbortSignal.timeout(3000) }) } catch {}
}

let pid = 0
try { pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim()) } catch {}

if (pid && alive(pid) && await health()) {
  await resume()
  console.log(`[start] Cortico 已在运行（pid ${pid}），已发送继续`)
  process.exit(0)
}
if (await health()) {
  await resume()
  console.log('[start] 7799 已有 Cortico 在跑（pid 文件缺失/过期），已发送继续')
  process.exit(0)
}

// OFM 代理
let proxyUp = false
try { const r = await fetch('http://127.0.0.1:18910/v1/responses', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(1200) }); proxyUp = r.status > 0 } catch {}
if (!proxyUp) {
  const fd = fs.openSync(path.join(CONTROL, 'proxy.log'), 'a')
  const p = spawn(NODE, [PROXY], { detached: true, stdio: ['ignore', fd, fd] })
  p.unref()
  console.log('[start] 已启动 OFM 代理（pid ' + p.pid + '）')
  await new Promise((r) => setTimeout(r, 1500))
}

// Cortico
// 监听地址：主人 2026-11-06 拍板（自己房间、自己的 WiFi，不给别人用）——
// 显式绑 0.0.0.0 让局域网里的自己的设备也能开控制台。宿主对这个组合有配套防护
// （wildcard 监听时 Host/Origin 校验放行；Windows 防火墙这条端口只对"专用网络"
// 配置档放行，连到外面的 WiFi 时公用档依然拦着——见 start-cortico-firewall.cmd）。
// 注意 WebUI 本身**没有登录鉴权**：这个决定只在"局域网内都是自己的设备"的前提下成立。
const BIND_HOST = process.env.CORTICO_BIND_HOST || '0.0.0.0'
// 代码树在哪只认 CORTICO_ROOT / 本仓 .env，不猜路径（缺了就明确报错，别起到别的检出上去）。
// 放在这里而不是模块顶层：--print-flags 这类只读查询不该因为没配宿主就跑不起来。
let CORTICO
try { CORTICO = hostRoot() } catch (e) { console.error('[start] ' + (e?.message ?? e)); process.exit(2) }
/**
 * 日志按天分文件：`cortico-YYYY-MM-DD.log`。
 *
 * 主人 2026-11-23："日志也被覆盖。之前所有每一天行动根本就没被记录。"
 * 以前所有会话都追加进同一个 `cortico.log`，单文件到几 MB 后只能靠人手动清，
 * 而清掉的东西不会回来——11-07 到 11-21 那半个月的启动与交接全没了。
 * 分天之后每天一个文件，谁都不会覆盖谁；保留由 `scripts/ops-log-gc.mjs` 管（默认 30 天）。
 */
function logFileFor(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return path.join(CONTROL, `cortico-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.log`)
}
const TODAY_LOG = logFileFor()
// 老的单文件在最后一次启动时保留原样（不删、不改），只是新会话不再往它里面写。
const fd = fs.openSync(TODAY_LOG, 'a')
const child = spawn(NODE, [...CA_FLAGS, path.join(CORTICO, 'bin', 'cortico.mjs'), BOT, '--port=7799', `--host=${BIND_HOST}`], {
  cwd: CORTICO, detached: true, stdio: ['ignore', fd, fd],
  // 传给子进程：扩展安装走 pnpm（另一个 node 进程），它也要读系统证书库
  env: { ...process.env, CORTICO_HOME: DEPLOY_ROOT, NODE_OPTIONS: [process.env.NODE_OPTIONS, ...CA_FLAGS].filter(Boolean).join(' ').trim() },
})
child.unref()
fs.writeFileSync(PID_FILE, String(child.pid) + '\n')
console.log('[start] Cortico 启动中（pid ' + child.pid + '），日志：' + TODAY_LOG)

for (let i = 0; i < 80; i++) {
  if (await health()) break
  await new Promise((r) => setTimeout(r, 500))
}
if (!(await health())) { console.error('[start] 40 秒内未就绪，请查看日志：' + TODAY_LOG); process.exit(1) }
await resume()
// 就绪地址：绑 wildcard 时打内网 IP（本机开 127.0.0.1 一样通），让主人直接拷得用的那一个
let lanUrl = ''
if (listensOnAll(BIND_HOST)) {
  const os = await import('node:os')
  const ni = Object.values(os.networkInterfaces()).flat().find((x) => x && x.family === 'IPv4' && !x.internal)
  if (ni) lanUrl = `http://${ni.address}:7799/`
}
console.log('[start] 就绪：http://127.0.0.1:7799/' + (lanUrl ? `（局域网：${lanUrl}）` : '') + '（已发送继续）')

function listensOnAll(host) {
  return host === '0.0.0.0' || host === '::'
}
