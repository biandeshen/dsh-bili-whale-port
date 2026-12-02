/**
 * Cortico Persona 实现（把三个对内能力包翻译成 Cortico 的 Persona 契约）。
 *
 * 关键点（这正是"鱼缸里的她"和"控制台里的她"过去分裂成两个人的根治处）：
 *   ① systemSegments() 汇总三个能力包的前缀 → 任何渠道发起的一轮，她都带着同一份场值与记忆；
 *   ② onDelivery() 在消息进入上下文之前汇总记忆召回 → 任何渠道的消息都能触发同一套召回；
 *   ③ 唯一的昼夜 tick 由 cap-state-rhythm 拥有，挂在 BotParts.onStart 上。
 *
 * 这一层是薄胶水：所有语义都在 5 个能力包里。
 */
import {
  toCorticoToolDef,
  type CorticoToolDef,
} from '../../cortico-adapter/src/index.ts'
import { createXiaoyuBotHub, type XiaoyuBotHub, type XiaoyuBotHubOptions } from './index.ts'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DreamTick } from '../../../capabilities/cap-state-rhythm/src/dream-tick.ts'
// P3-a：心跳的"别对着死端点空转"退避要用当日通道判定，读数只来自宿主计费账（零额外调用）
import { readCostToday } from '../../../capabilities/cap-state-rhythm/src/cost-today.ts'
import { STALL_STEP_MAX, stallScheduleMs, stallNotice } from './stall-backoff.ts'
import { readStallState, writeStallState, clearStallState } from './stall-state.ts'
import { isAsleep } from '../../../capabilities/cap-state-rhythm/src/life-stages.ts'
import { setOwnerName } from '../../../kernel/persona-core/src/naming.ts'
import { LifeHeartbeat, quietLine } from '../../../capabilities/cap-state-rhythm/src/life-heartbeat.ts'
import { XIAOYU_CONTEXT_DEFAULTS, type ContextStagePolicy } from './context-config.ts'
import { effectiveBudget } from './context-budget.ts'
import { renderHandoffNote, handoffStamp, type NoteRecord } from './handoff-note.ts'
import { decideSpend, type BudgetCaps } from '../../../capabilities/cap-state-rhythm/src/spend-cap.ts'
import { DREAM_SESSION_ID, type DreamReflectionConfig } from '../../../capabilities/cap-state-rhythm/src/dream-reflection.ts'
import { runDreamReflection } from './dream-reflection-runner.ts'

export const MAIN_SESSION = 'main'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// HERE = packages/cortico-bot-xiaoyu/src → 上两层到 packages/，再进本包 persona/
const PERSONA_DIR = path.resolve(HERE, '..', '..', 'cortico-bot-xiaoyu', 'persona')

/** 读包内正本；不存在返回 null（让调用方决定兜底）。 */
function readPersonaFile(name: string): string | null {
  try {
    const p = path.join(PERSONA_DIR, name)
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null
  } catch {
    return null
  }
}

/** 部署覆盖优先（主人微调的提示词是私有资产，不进代码包）；否则用包内正本。 */
function personaText(homeDir: string, name: string): string | null {
  try {
    const override = path.join(homeDir, 'prompts', name)
    if (fs.existsSync(override)) return fs.readFileSync(override, 'utf8')
  } catch {}
  return readPersonaFile(name)
}

/** Cortico Persona 的最小形状（见 Cortico src/core/types.ts:1016）。 */
export interface CorticoPersonaShape {
  systemSegments(ctx: { now: Date; timezone: string; worlds: unknown[] }): Promise<Array<{ title: string; text: string; sourceKey?: string }>>
  onDelivery?(ctx: { now: Date; timezone: string; events: ReadonlyArray<{ type: string; source: string; text?: string; atMs?: number; meta?: Record<string, unknown> }> }): Promise<string[]>
  /**
   * 交接策略：把快照压成一份笔记，返回空尾。
   *
   * **这是 keepRatio 唯一的读取点**。不实现它，Core 只能按物理上限从尾部重建——
   * 2026-11-23 线上就是如此：40 次「上下文交接完成」，每次之后计数仍是 500k，
   * 于是 Core 判"这个上限下压不动"把闸永久关掉，一路 500k–730k 烧到 402。
   */
  onHandoff?(snapshot: ReadonlyArray<unknown>, ctx: { hardTokens: number | null }): Promise<{ tail: unknown[] | null; trim?: boolean }>
  declareSessions(): unknown[]
  ownToolNames?(): string[]
  memoryDir: string
  blobs: { put(nameHint: string, bytes: Uint8Array, mime: string): string; get(handle: string): { bytes: Uint8Array; mime: string } | null; list(prefix?: string): Array<{ handle: string; mime: string; size: number }> }
  attach(core: unknown): void
  webUi?(language?: string): unknown
}

export interface XiaoYuPersonaOptions extends XiaoyuBotHubOptions {
  rounds?: { soft: number; hard: number }
  /**
   * 心跳基准间隔（毫秒）；返回 null = 主人关了心跳。**每拍重读**，所以 WebUI 改了立刻生效。
   * 由 BotDefinition 从部署配置 `tick.intervalMinutes` 传进来。
   */
  tickDelayMs?: (now: Date) => number | null
  /**
   * 两次**真正叫醒**之间的最小间隔（毫秒）；返回 0/缺省 = 不限。
   *
   * 抄上游 `night.minGapMin`（默认 10 分钟，硬下限）：上游原文说
   * 「窗口挤不下就少醒几次，不自动压缩间隔」——主人要的是"每次至少隔 10 分钟"。
   * 与我们已有的 `tickDelayMs` 不同：那个是"多久评估一次"（评估不花钱），
   * 这个是"评估通过后多久才允许真的叫模型"。
   */
  tickMinWakeGapMs?: (now: Date) => number
  /**
   * 上下文阶段预算。**每拍现读**，主人在 WebUI 改了立刻生效，不用重启。
   * 不给就用 XIAOYU_CONTEXT_DEFAULTS。
   */
  context?: () => ContextStagePolicy
  /**
   * 记忆分层配置（核心常驻上限 / 活跃容量 / 归档阈值）。**现读**，
   * 主人在 WebUI「配置」页签改完立刻生效，不用重启。
   * 不给就用 cap-memory 的默认（8 / 40 / 0.35）。
   */
  memoryConfig?: () => { residentCap?: number; activeCap?: number; archiveThreshold?: number }
  /**
   * 睡前反思的配置（现读）。**默认关**——要花模型钱得主人显式打开。
   * 由 BotDefinition 从部署配置 `reflection` 段传进来。
   */
  reflection?: () => Partial<DreamReflectionConfig>
  /**
   * 成本硬闸（现读）。不给就用 spend-cap 的默认（日 300 万 tok / 单次 40 万 / 连败 3 次停）。
   * 由 BotDefinition 从部署配置 `budget` 段传进来。
   */
  budgetCaps?: () => BudgetCaps
  /**
   * 她怎么称呼主人（现读）。不给就沿用内核默认「鱼片」。
   *
   * 为什么要有这个口：称呼散在独白 / 禁称表 / 日记抬头 / 活动文案四处，
   * 都从 `persona-core/naming` 取；名字只有装配时交给内核一次，那四处才跟着走。
   */
  ownerName?: () => string
}

export class XiaoYuPersona implements CorticoPersonaShape {
  readonly hub: XiaoyuBotHub
  readonly memoryDir: string
  readonly blobs: CorticoPersonaShape['blobs']
  private readonly rounds: { soft: number; hard: number }
  /** 她自己醒过来的那拍（缺了它，她只在有人戳时才动——那就不是人格，是聊天窗口） */
  private heartbeat: LifeHeartbeat | null = null
  private core: any = null
  private started = false
  /** 上下文阶段预算（现读，WebUI 改了即生效） */
  private readonly contextPolicy: () => ContextStagePolicy
  /** 记忆分层配置（现读，WebUI 改了即生效）：核心常驻上限 / 活跃容量 / 归档阈值 */
  private readonly memoryConfig?: () => { residentCap?: number; activeCap?: number; archiveThreshold?: number }
  /** 睡前反思配置（现读）：默认关，每天最多一次，轮数硬上限 */
  private readonly reflectionConfig?: () => Partial<DreamReflectionConfig>
  /** 成本硬闸配置（现读）：日预算 / 单次上限 / 连败停机。不给就用 spend-cap 的默认。 */
  private readonly budgetCaps?: () => BudgetCaps
  /** 称呼（现读）：每次要用到她的话之前对齐一次内核，主人在面板改完下一句就跟着走 */
  private readonly ownerNameFn?: () => string
  /** 已经就上下文压力提醒过主人；交接后清零 */
  private pressureWarned = false
  /** 已经就"预算被物理窗口压低"记过一次日志；记的值变了才再记（避免每拍刷屏） */
  private budgetClampNoted = 0
  /** 上一份交接笔记的落点（相对 memoryDir）；醒来那句话要读它 */
  private lastHandoffFile: string | null = null

  constructor(opts: XiaoYuPersonaOptions) {
    this.hub = createXiaoyuBotHub({
      ...opts,
      // 她自己做过事 = 不是"安静"：安静时长从她这一笔重新算。
      // （空拍退避已删，但 quietLine 还在用这个数；不接的话她做了一整晚的事，
      // 下一拍的开场白还是"已安静 5 小时"。）
      onActionRecorded: (rec) => {
        this.heartbeat?.noteActivity()
        opts.onActionRecorded?.(rec)
      },
    })
    this.memoryDir = opts.homeDir
    this.rounds = opts.rounds ?? { soft: 6, hard: 12 }
    this.contextPolicy = opts.context ?? ((): ContextStagePolicy => XIAOYU_CONTEXT_DEFAULTS)
    this.memoryConfig = opts.memoryConfig
    this.reflectionConfig = opts.reflection
    this.budgetCaps = opts.budgetCaps
    this.ownerNameFn = opts.ownerName
    this.syncOwnerName()
    // blobs 走 workspace 的 mem: 句柄（与框架 Memory 同一套后端）
    this.blobs = {
      put: (nameHint, bytes, mime) => this.hub.blobs.put(nameHint, bytes, mime),
      get: (handle) => this.hub.blobs.get(handle),
      list: (prefix) => this.hub.blobs.list(prefix),
    }
    if (opts.tickDelayMs) {
      this.heartbeat = new LifeHeartbeat({
        baseline: opts.tickDelayMs,
        ...(opts.tickMinWakeGapMs ? { minWakeGapMs: opts.tickMinWakeGapMs } : {}),
        onFire: () => {
          const core = this.core
          // **在这一拍落下的当下**就把下一拍的真时间抓住。
          // 文本是延迟生成的（injectDeferred 在投递时才调 make），那时再问心跳，
          // 拿到的是"再下一拍"，而且拿到的时刻也可能已经晚到账上写不下（守卫会退回
          // 3–7 分钟随机值）。于是 2026-11-05 线上账上写"3 分钟后评估"，
          // 实际心跳在 10 分钟后——**账与事实对不上**，健康检查据此报假警。
          const nextFireAt = this.heartbeat?.nextFireAt() ?? 0
          // 文本在投递那一刻生成：先记一拍作息账，再按账上的理由说话。
          const make = () => {
            const quiet = this.heartbeat?.quietSeconds() ?? 0
            const rhythm = this.hub.capabilities.find((c) => c.id === 'state-rhythm') as any
            let tick: any = null
            try {
              tick = typeof rhythm?.lifeTick === 'function'
                ? rhythm.lifeTick(nextFireAt)
                : null
            } catch (e) {
              this.hostLog('warn', `作息对账失败（不阻断心跳）：${String((e as any)?.message ?? e)}`)
            }
            /**
             * **她不该动的时候，一个字都不注入**（2026-11-05 线上活故障，主人："她现在甚至都不回我消息"）。
             *
             * 实测会话记录 384 条里，心跳自己灌进来的 user 消息 **125 条**，
             * 真人的只有 **17 条**——噪声占 88%；她的 105 段回复里 **83 段是"待着，不动"**。
             * 她的心思全花在向主人播报"这一拍我不动"上，主人的话被挤到中间
             * （lost-in-the-middle：同样内容放在中段，准确率掉 15–20 个百分点）。
             *
             * 这是实现偏离了设计：`decideAction` 的概率门（persona-core/src/rhythm.ts:108）
             * 本意是**决定要不要叫醒她**，我们实现成了"先叫醒她，再告诉她别动"。
             * 每 5 分钟花一次模型调用，换回一句"待着，不动"。
             *
             * 修法就是回到原意：账**照记**（lifeTick 在上面已经跑完，actionsToday /
             * nextCheckAt / 理由都进账本，主人随时查得到），但 `shouldAct=false` 时
             * **返回 null 不投递**。宿主的 renderDeferred 见 null 就 `continue`
             * （Cortico src/core/loop.ts:671「未生成正文，不归档、不投递」），
             * 批里没有正文 → changed=false → 不唤模型。**一次调用都不花。**
             */
            /**
             * P3-a：对着死端点空转时要退避，**不是**给她加配额。
             *
             * 今天的实测：601 个回合重试到 ordinal=3（≈当日 2396 次失败行）、失败中位 49 毫秒，
             * 而投递节奏仍是每 30–90 秒一拍 —— 每拍都去撞一个必然 402 的门，
             * 既不为她做事，也不省钱（省钱是副作用，省的是空转的日志与事故噪声）。
             * 所以这里只在 `cost.verdict` 判成 stalled-auth / throttled 时把**投递**掐掉，
             * 并把下一次检查推到 1/2/4/8/16/30 分钟（封顶 30 分钟）；
             * 一旦通道恢复（verdict 不再是这两种）立刻清零，回到原节奏，她一次机会都不少。
             *
             * 状态存在 this 上的一个私有槽（见下），重启会清零——最坏退化成"照原节奏撞几下"，
             * 不会退化成"她今天不许动"。这条界线是有意的：被拆掉的变相配额不许借这个口子还魂。
             */
            try {
              const dataDir = path.join(this.memoryDir, 'data')
              /**
               * 只按**当前端点**算停摆（2026-11-21 真机验收修）。
               *
               * 现场：把 activeProvider 从 mimo 换成本地 lmstudio，实例起来第一件事却是
               * 「上游不通，心跳退避 2 分钟（402）lastFailure: 2026-11-14」——
               * 那 141 条 402 全是六天前 mimo 的账。她拿着别人的欠费记录不敢动。
               *
               * 取不到端点名就传 undefined（退回旧行为：全部历史都算），
               * 因为"读不到"不该变成"不设防"。
               */
              /**
               * 取当前端点名，只按它算停摆（2026-11-21 真机验收修）。
               *
               * 现场：把 activeProvider 从 mimo 换成本地 lmstudio，实例起来第一件事却是
               * 「上游不通，心跳退避 2 分钟（402）lastFailure: 2026-11-14」——
               * 那 141 条 402 全是六天前 mimo 的账。她拿着别人的欠费记录不敢动。
               *
               * **不能从 core 取**：`attach()` 收到的是 `CoreApi`（core/types.ts:522），
               * 里面没有 activeEndpoint；带它的那个对象在 `bot.ts` 的 debug 段里，
               * 是给 WebUI 的，persona 拿不到。所以直接读部署配置——`memoryDir` 就是部署根。
               * 读不到就传 undefined（退回旧行为），"读不到"不该变成"不设防"。
               */
              const providerName = (() => {
                try {
                  const j = JSON.parse(fs.readFileSync(path.join(this.memoryDir, 'config.json'), 'utf8'))
                  return typeof j?.activeProvider === 'string' && j.activeProvider ? j.activeProvider : undefined
                } catch { return undefined }
              })()
              const c = readCostToday({ dataDir, ...(providerName ? { provider: providerName } : {}) })
              // 退避状态落盘（2026-11-14）：只放 this 上时，重启即清零，刚欠费的机器又按 30 秒一拍往回撞。
              const st = readStallState(dataDir)
              if (c.verdict === 'stalled-auth' || c.verdict === 'throttled') {
                if (Date.now() < st.until) return null // 退避窗口内：不投递、不叫模型、不撞门
                st.step = Math.min(st.step + 1, STALL_STEP_MAX)
                const waitMs = stallScheduleMs(st.step)
                st.until = Date.now() + waitMs
                st.kind = c.verdict
                st.lastFailureAt = c.last402At || new Date().toISOString()
                writeStallState(dataDir, st)
                this.hostLog('warn', `${stallNotice(st.step)}（${c.verdict === 'stalled-auth' ? '额度被拒 402' : '限速 429 类'}）`, { until: new Date(st.until).toISOString(), lastFailure: c.last402At || undefined })
                return null
              }
              if (st.until !== 0 || st.step !== 0) {
                this.hostLog('info', '上游恢复（成功后才有这条），心跳退避清零，回到原节奏')
                clearStallState(dataDir)
              }
            } catch { /* 读不到成本账就照常投递：宁可多撞几下，也不要把"读不到"变成她不说话的理由 */ }
            if (tick && tick.shouldAct === false) return null
            return `${quietLine(quiet)}${this.rhythmLine(tick)}`
          }
          try {
            if (typeof core?.injectDeferred === 'function') core.injectDeferred('tick', make)
            else core?.injectInternal?.(make())
          } catch (e) {
            this.hostLog('warn', `心跳投递失败：${String((e as any)?.message ?? e)}`)
          }
        },
      })
    }
  }

  /**
   * 把"这一拍的作息账"翻成她看得懂的一句话。
   *
   * 关键在**理由必须说出来**：旧架构里她不动是沉默的（decideAction 返回 act:false 就完了），
   * 于是"她今天没做事"分不清是累了的正常结果，还是循环断了。
   * 现在 gap/cap/tired/content 四种不动各有各的说法，账面上看得见。
   */
  private rhythmLine(tick: any): string {
    this.syncOwnerName()
    if (!tick) return '这一拍没人找她——她可以自己决定做点什么（看一条、记一笔、或者就待着），'
      + '但做过的事必须对得上账：没做的不写，写了的要有凭据。'
    const since = Number(tick.lastActionAt ?? 0) > 0
      ? `距上次行动 ${Math.max(0, Math.round((tick.now - Number(tick.lastActionAt)) / 60000))} 分钟`
      : '账上还没有过一次行动（刚搬家或刚清过状态，这不等于她睡了很久）'
    // 三态要说清是三态：累了歇着 ≠ 睡着了。主人那句话点的就是这个——
    // "人累了就会休息，她不也能这样？"能，但休息不触发夜间记忆结算，睡觉才触发。
    const state = tick.rest === 'asleep' ? '她在睡着时段（记忆结算与遗忘叙事在这时跑）'
      : tick.rest === 'resting' ? '她有点累，在歇着（体力慢慢回，但不算睡着，不做梦）'
      : '她醒着'
    const head = `【作息对账】${since}；今天已做 ${tick.actionsToday} 件；${state}；`
    if (!tick.shouldAct) {
      const why: Record<string, string> = {
        gap: '间隔还没到，这一拍先不动',
        cap: '今天的事做满了上限，这一拍先不动',
        tired: '体力不够，这一拍先不动',
        content: '没什么想动的理由，这一拍就待着',
        asleep: '夜里这个点她在睡着，这一拍不叫她',
        forced: '主人设定了强制休息，这一拍不叫她',
      }
      // 这一支现在不会投递（shouldAct=false 时 make() 直接返回 null），
      // 留作直接调用 lifeTick / 日志排查时的可读文本。
      return `${head}${why[String(tick.reason)] ?? `这一拍不动（理由：${tick.reason || '未知'}）`}。`
    }
    // 要动的时候，persona-core 那边已经写好了人话理由（"有点无聊，想找点新鲜的看"等），
    // 不要在这儿再编一套——两套说法迟早对不上账。
    // 括号里写**活动名**（找点新鲜的 / 想想事 / 动一动…），不再打英文 kind——
    // 她自己的账是给人看的，不是给日志看的。
    const what = String((tick as any).activityLabel ?? '') || String(tick.kind ?? '')
    const activity = String((tick as any).activityType ?? '')
    /**
     * 2026-11-06 两处文本修的坑（都是线上她的原话点出来的）：
     *
     * ① "想动，但这会儿没有凭据可动——主人睡了，没指令、没新素材"：
     *    7 类日常活动一条凭据都不需要（只有往 B 站发东西才要登录态与复核）。
     *    这个误解是文本没写清造成的。
     *
     * ② "想动——跳了几下活动筋骨。这一拍没有新素材、没有指令，待着"：
     *    「动」只到一句话，没落到手上——说了跳几下，然后没有任何工具调用，
     *    什么都没留下。所以这里按类给**具体的落手处**（全是她已有的工具，不发明新机制）：
     *      · reflect → diary_write（私人本）/ memory_remember
     *      · explore / consume → 翻推荐看一条（读侧），看完 mood_apply 带 note
     *      · social → memory_recall 翻旧记录
     *      · create / exercise / rest → 做完 diary_write 一句
     *    出口清单是提示词，不是硬拦：她可以不听，但"动"字之后不能再空手。
     *
     * ③ **必须点名工具**（2026-11-06 首夜 226 笔 life_do、零次 bili_* 调用）：
     *    原来写「去推荐里翻一条没看过的（**读侧命令**）」——"读侧命令"是**我们的说法**，
     *    不是工具名。她照字面理解成"读点东西"，于是把 explore 做成了**翻自己的记忆池**
     *    （"翻记忆池找所有看过的视频，从10-25第一条雨声数到11-03…"同一句重复 10+ 次），
     *    一次都没去 B 站。活动文案说的是"在推荐里翻到没见过的角落"，
     *    落手处却说"读侧命令"——两边对不上，她就近选了记忆池（memory_recall 最熟）。
     *    现在直接写工具名：她不需要猜"读侧命令"是哪个。
     */
    const outlets: Record<string, string> = {
      reflect: '比如 diary_write 在私人本写一小段，或 memory_remember 存一条',
      explore: '比如调 bili_feed 拿推荐里的候选，挑一条没看过的，再用 bili_debrief 深读（{"bvid":"<BV号>"}）',
      consume: '比如调 bili_feed 拿推荐里的候选，挑一条轻松的深读看完，然后 mood_apply 带一句 note',
      social: '比如调 memory_recall 翻翻以前的记录',
      create: '比如调 diary_write 写几句碎碎念',
      exercise: '比如活动完调 diary_write 在私人本记一句',
      rest: '比如歇完调 diary_write 在私人本记一句',
    }
    const outlet = outlets[activity]
    return `${head}她想动（${what}）：${tick.reason}；冲动强度 ${Number(tick.urge).toFixed(2)}。`
      + `就去做这一类${activity ? `（${activity}）` : ''}${outlet ? `，落手处：${outlet}` : ''}。`
      + '这些日常小事不需要任何凭据，不用等指令、新素材或登录；'
      + '做完再用 life_do 记一笔（附一句具体做了什么），没做就别记：账上的假数比空着更坏。'
  }

  /** 框架在 declareSessions 之前把 CoreApi 交过来；这里留作能力包注入 CoreApi 的通道。 */
  attach(core: unknown): void {
    this.core = core
  }

  /**
   * 把配置里的称呼对齐进内核。空值不清名（`setOwnerName` 自己守着），
   * 所以主人把这栏清空 = 回到默认「鱼片」，不会变成空白称呼。
   */
  private syncOwnerName(): void {
    if (!this.ownerNameFn) return
    try { setOwnerName(this.ownerNameFn()) } catch { /* 读不到配置就沿用当前称呼 */ }
  }

  /** 读她账上的作息（反思要算"睡了多久"）。读不到就当作没睡过。 */
  private readLifeForReflection(): { lastActionAt?: number } | null {
    try {
      const f = path.join(this.memoryDir, 'data', 'persona', 'life.json')
      return JSON.parse(fs.readFileSync(f, 'utf8'))
    } catch {
      return null
    }
  }

  /**
   * 反思那一轮的上下文：她是谁 + 这几天身上发生了什么 + 今天沉下去的旧事。
   * 只给她自己的东西——**不碰主人的会话原文**。
   */
  private reflectionPromptContext(): {
    constitution?: string
    orientation?: string
    state?: string
    archived?: string
    today?: string
  } {
    const constitution = personaText(this.memoryDir, 'CONSTITUTION.md') ?? undefined
    const orientation = personaText(this.memoryDir, 'ORIENTATION.md') ?? undefined
    let state = ''
    let archived = ''
    try {
      const memoryCap = this.hub.capabilities.find((c) => c.id === 'memory') as any
      const store = memoryCap?.store
      if (store) {
        const recent = store.readAll({ tier: 'active' }).slice(-8)
        state = recent.map((c: any) => `- ${String(c.content ?? '').slice(0, 60)}`).join('\n')
        const arch = store.readAll({ tier: 'archived' }).slice(-5)
        archived = arch.map((c: any) => `- ${String(c.content ?? '').slice(0, 60)}`).join('\n')
      }
    } catch { /* 读不到就少给一段，不影响反思本身 */ }
    const today = new Date().toLocaleDateString('sv-SE')
    return {
      ...(constitution ? { constitution } : {}),
      ...(orientation ? { orientation } : {}),
      ...(state ? { state } : {}),
      ...(archived ? { archived } : {}),
      today,
    }
  }

  /**
   * 宿主日志的安全写法（2026-11-04 08:24 线上就是在这儿崩的，7799 停了半小时）。
   *
   * Cortico 的 `core.log` 是 **Logger 对象**（`info/warn/error(msg, data)`，见
   * Cortico src/core/types.ts:1181），不是 `(level, msg)` 函数。原先写成
   * `this.core?.log?.('info', msg)`：可选调用只挡 null/undefined，**挡不住
   * "属性存在但不是函数"**，于是 TypeError 从 DreamTick 的 catch 处理器里冒出去，
   * 框架按未捕获异常关机——错误处理器自己成了错误源，还把原始异常一起吞了。
   *
   * 所以这里：认对象形状优先，函数形状兜底，任何情况都不许抛。
   */
  private hostLog(level: 'info' | 'warn' | 'error', msg: string, meta?: unknown): void {
    try {
      const log: any = (this.core as any)?.log
      if (!log) return
      if (typeof log === 'function') { log(level, msg); return }
      const fn = typeof log[level] === 'function' ? log[level] : log.warn
      if (typeof fn === 'function') fn.call(log, msg, meta)
    } catch { /* 日志写不出去绝不能把她的循环带崩 */ }
  }

  /** 挂载能力包（由 BotParts.onStart 调用）。 */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    await this.hub.start({
      homeDir: this.memoryDir,
      dataDir: this.memoryDir,
      workspaceDir: this.memoryDir,
      pushEvent: (ev) => {
        const core = this.core
        if (core?.pushEvent) {
          core.pushEvent({
            type: ev.type,
            source: ev.source,
            senderKey: ev.source,
            text: ev.text,
            meta: ev.meta,
            atMs: ev.atMs,
          })
        }
      },
      log: (level, msg, meta) => this.hostLog(level, msg, meta),
    })
    // 做梦系统：她睡着时由记忆能力包做每日结算，归档叙事写进私人日记。
    // 与生活 tick 同源挂载（此处），全局唯一；醒着/force_awake 时循环空转。
    const stateRhythm = this.hub.capabilities.find((c) => c.id === 'state-rhythm') as any
    const memoryCap = this.hub.capabilities.find((c) => c.id === 'memory') as any
    const diaryDir = path.join(this.memoryDir, 'workspace', 'diary')
    if (stateRhythm && memoryCap) {
      const store = memoryCap.store ?? null
      // 睡着判据由能力包自己给（它绑好了时段、模式与体力）：先取 lifeAsleep()，
      // 取不到才退回模块级 isAsleep。
      // 以前是反过来——从能力包对象上找 `isAsleep`（那是模块级导出，对象上没有），
      // 于是每晚抛 "this.opts.isAsleep is not a function" 被 catch 吞掉，
      // 也就是说：**她从来没有真正做过梦**，结算与遗忘叙事一次都没跑过。
      const asleepOf = typeof stateRhythm.lifeAsleep === 'function'
        ? (_lastActionAt: number | null | undefined, now: number, _mode?: string) => stateRhythm.lifeAsleep(now)
        : (lastActionAt: number | null | undefined, now: number, mode?: string) =>
            isAsleep(lastActionAt, now, (mode ?? 'auto') as never)
      if (store) {
        this.dream = new DreamTick({
          lifeFile: path.join(this.memoryDir, 'data', 'persona', 'life.json'),
          isAsleep: asleepOf,
          settle: (days, threshold) => store.settle(days, threshold),
          // 归档阈值现读（配置里的 memory.archiveThreshold 真的生效）
          archiveThreshold: this.memoryConfig?.().archiveThreshold,
          dreamDigest: (r) => store.dreamDigest(r),
          onDream: (digest, count) => {
            if (!digest) return null
            try {
              const diaryFile = path.join(diaryDir, 'private.md')
              const line = `\n- [${new Date().toISOString().slice(0, 10)}] ${digest}\n`
              fs.appendFileSync(diaryFile, line, 'utf8')
              this.hostLog('info', `做梦：${count} 条记忆沉入归档，已写进私人日记`)
            } catch (e) { /* 日记写失败不影响结算本身，但要留痕 */
              this.hostLog('warn', `做梦日记写失败：${String((e as any)?.message ?? e)}`)
            }
            return digest
          },
          log: (level, msg) => this.hostLog(level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info', msg),
          /**
           * 睡前的反思（主人拍板：反思花模型钱）。
           *
           * 放在本地结算**之后**：做梦这条正路（沉记忆 + 遗忘叙事）先跑完，
           * 反思是额外的一件事，失败也不影响它。
           * 临时 session（不落主对话）+ 每天最多一次 + 轮数硬上限，都在 runner 里。
           */
          onReflect: async () => {
            const outcome = await runDreamReflection({
              core: this.core,
              ledgerFile: path.join(this.memoryDir, 'data', 'persona', 'dream-reflection.json'),
              getConfig: () => this.reflectionConfig?.() ?? {},
              promptContext: () => this.reflectionPromptContext(),
              sleptHours: () => {
                const life = this.readLifeForReflection()
                const last = Number(life?.lastActionAt ?? 0)
                return last > 0 ? (Date.now() - last) / 3600_000 : 0
              },
            })
            this.hostLog('info', `睡前反思：${outcome.reason}${outcome.surfaced ? ` · ${outcome.surfaced.slice(0, 120)}` : ''}`)
          },
        })
        this.dream.start()
      }
    }
    // 心跳：她自己醒过来的那拍。**重写时漏接的就是这一条**——
    // 旧内建 bot 在 onStart 里 startRhythm()，转接头只挂了 DreamTick，
    // 于是她只在有人戳 / 来消息时才动，2026-11-04 实测 actionsToday 全天 0。
    this.heartbeat?.start()
    /**
     * 排程一建立就把真时间写回作息账。
     * 不写的话，重启后最长几分钟里 `life.json` 还挂着上一个进程留下的过去时间，
     * 健康检查据此报「下次状态评估已过期」——那是假警，但每次重启都会响一次。
     */
    const rhythm = this.hub.capabilities.find((c) => c.id === 'state-rhythm') as any
    if (typeof rhythm?.markNextCheck === 'function') rhythm.markNextCheck(this.heartbeat?.nextFireAt() ?? 0)
  }

  async stop(): Promise<void> {
    if (!this.started) return
    this.started = false
    this.heartbeat?.stop()
    this.dream?.stop()
    await this.hub.stop()
  }

  private dream: DreamTick | null = null

  /** 汇总三个对内能力包的系统前缀：场值与心情 + 核心记忆 + 意见箱主人批复。 */
  async systemSegments(ctx: { now: Date; timezone: string; worlds: unknown[] }): Promise<Array<{ title: string; text: string; sourceKey?: string }>> {
    this.syncOwnerName()
    // 人格正本在最前：CONSTITUTION（她是谁+铁律+记忆观）→ ORIENTATION（这一轮怎么做）。
    // 部署 prompts/ 覆盖优先（主人微调不进代码包）；包内 persona/ 是正本。
    const blocks: Array<{ title: string; text: string; sourceKey?: string }> = []
    const constitution = personaText(this.memoryDir, 'CONSTITUTION.md')
    if (constitution) {
      blocks.push({ title: '我的宪法', text: constitution, sourceKey: 'persona.CONSTITUTION' })
    }
    const orientation = personaText(this.memoryDir, 'ORIENTATION.md')
    if (orientation) {
      blocks.push({ title: '这一轮怎么做', text: orientation, sourceKey: 'persona.ORIENTATION' })
    }
    const capBlocks = (await this.hub.assembleSystemPrefix({ now: ctx.now, timezone: ctx.timezone })) as never
    return [...blocks, ...capBlocks]
  }

  /**
   * 这一批里有没有**真的**有人叫她。
   *
   * 用途：只认真事件来推进"安静时长"（`quietSeconds` 的开场白按它算）。
   * 空拍退避已在 2026-11-06 删掉（shouldAct=false 不投递、不花调用），
   * 所以这里不再承担"给退避清零"的职责——但仍要区分"主人来找她"与"她自己叫自己"，
   * 否则她每 5 分钟给自己发一句 tick，开场白会永远是"已安静 5 分钟"。
   *
   * 宿主的标记是确定的，不用猜：
   *   · `injectInternal` / `injectDeferred` → `origin: 'internal'`、`source: 'persona'`
   *     （Cortico src/core/loop.ts:1991 与 :2017）
   *   · World / 面板经 `pushEvent` 进来的 → `origin: 'external'`（World 不给时 Core 填）
   *
   * 所以"有人叫她"= 这一批里至少有一条不是 internal。
   * 主人戳醒（`persona.wake_now`）、收件箱事件、控制台消息都是 external，照常算；
   * 她自己给自己的 tick、能力包注入的回忆块都不算。
   */
  private isRealActivity(events: ReadonlyArray<{ source?: string; origin?: string }>): boolean {
    return (events ?? []).some((e) => (e as any)?.origin !== 'internal')
  }

  /**
   * 消息进上下文之前：汇总三个包的召回并经 core.injectInternal 注入（跨渠道一致的自动回忆）。
   *
   * 宿主契约（src/core/loop.ts:693）：onDelivery 的**返回值会被忽略**，注入只能走
   * `core.injectInternal`（钩子执行期 Core 把它收集进当前批，排在外部正文之前）。
   * 单个能力包抛错不拖垮整批：逐包 try/catch。
   */
  async onDelivery(ctx: { now?: Date; timezone?: string; events: ReadonlyArray<{ type: string; source: string; text?: string; atMs?: number; meta?: Record<string, unknown> }> }): Promise<void> {
    this.syncOwnerName()
    /**
     * 有外部事件到达 = 她被人叫过：重置"安静时长"的起点。
     *
     * **心跳自己注入的 tick 不算**：它每 5 分钟来一次，算了的话开场白永远是
     * "已安静 5 分钟"（2026-11-05 线上实测）。
     * 判据：**只认真事件**——主人发的消息、World 投递的外部事件；
     * 她自己记下一笔行动（life_do）也由能力包回调重置。
     */
    if (this.isRealActivity(ctx.events)) this.heartbeat?.noteActivity()
    /**
     * 每次唤醒开始，把工具调用闸门清零（2026-11-14）。
     * 抄 LangChain ToolCallLimitMiddleware 的 run_limit 语义：一次 invocation 内计数，
     * 新一批投递时重置。**不跨批累计** —— 那就变成"她今天能做几件事"了，主人禁过。
     */
    try { this.hub.resetToolGate() } catch { /* 闸门重置失败不该拦住这一批 */ }
    // 投递路径的纪律：这里抛任何错，宿主只给一行无详情的 WARN（实测），注入全部丢失。
    // 所以整段兜底：宁可这一批不带回忆，也不能让异常冒出去。
    try {
      /**
       * **宿主在 onDelivery 上只给 `{ events }`**（Cortico src/core/loop.ts:693：
       * `persona.onDelivery?.({ events: [...delivered] })`），没有 now 也没有 timezone——
       * 与 systemSegments 的 `{now, timezone, worlds}` 不一样（loop.ts:544 那个确实给）。
       * 2026-11-04 线上实测：我们照 systemSegments 的形状写了这里，于是
       * `ctx.now.getTime()` 每拍抛 TypeError，**她每次醒来都拿不到心情与记忆召回**，
       * 只能空转（日志里成片的「onDelivery 注入失败（state-rhythm/memory）：
       * Cannot read properties of undefined (reading 'getTime')」）。
       * 所以这里自己兜底求值，不指望宿主给。
       */
      const now = ctx.now instanceof Date ? ctx.now : new Date(Number((ctx as any).nowMs ?? Date.now()))
      const timezone = (ctx as any).timezone
        ?? Intl.DateTimeFormat().resolvedOptions().timeZone
        ?? 'Asia/Shanghai'
      for (const cap of this.hub.capabilities) {
        if (!cap.onMessageDelivery) continue
        try {
          const lines = await cap.onMessageDelivery({
            now,
            timezone,
            events: ctx.events.map((e) => ({
              type: e.type,
              source: e.source,
              text: e.text ?? '',
              atMs: e.atMs ?? now.getTime(),
              meta: e.meta,
            })),
          })
          for (const line of lines) {
            if (line && line.trim()) this.core?.injectInternal?.(line)
          }
        } catch (e) {
          this.hostLog('warn', `onDelivery 注入失败（${cap.id}）：${String((e as any)?.message ?? e)}`)
        }
      }
    } catch (e) {
      // 整批兜底也要留痕：以前这里静默吞掉，线上一片"她不动"却查不到出处
      this.hostLog('warn', `onDelivery 整批注入兜底：${String((e as any)?.message ?? e)}`)
    }
  }

  /** 10 个对内工具（mood/memory/diary/judgment/feedback）挂在主会话上。 */
  ownToolNames(): string[] {
    return this.hub.tools().map((t) => t.name)
  }

  /**
   * 批末上下文压力裁量：超软阈值先提醒，再超就请求交接。
   *
   * 这段对应宿主 cormini 的 onBatchEnd（bots/cormini/persona/persona.ts:653）。
   * **以前小鱼没有这一段**，于是「上下文预算」那个旋钮即便配上去也是摆设：
   * 她的上下文只会一路涨到 Core 的物理上限才被强制交接，中间没有软预警，
   * 也没有她自己安排的交接点（交接后保留多少由 keepRatio 定）。
   *
   * 语义与宿主一致：软阈值 = 阶段预算 × softRatio；超了先注入一句速记提醒
   * （她拿到一轮落笔时间），下一批仍超才请求交接。Core 在超过物理上限时强制交接。
   */
  onBatchEnd(): void {
    const core = this.core
    if (!core) return
    try {
      const info = core.sessionInfo?.(MAIN_SESSION)
      const est = Number(info?.estTokens)
      if (!Number.isFinite(est)) return
      /**
       * **预算要跟当前端点的物理窗口取小**（2026-11-21 主人点出"要允许不同供应商不同预算"）。
       *
       * 原来这里直接用 `contextPolicy().maxTokens`：那是部署级全局值（500000，给 mimo 1M 窗口设的）。
       * 把手换成本地 160k 模型后它一字未改，软预警线 425000 永远够不到 ——
       * 她不预警、不主动交接，一路顶到上游报错；而 LM Studio 超限回 500，
       * 宿主连"超限"都判不出（任务 105），于是那一路连交接都不会触发。
       *
       * `info.hardTokens` 是宿主按**当前活跃端点**算出来的真实输入上限
       * （窗口取小 − 输出上限，src/core/types.ts:507）。它已经按 provider 分开了，
       * 所以不需要我们再存一份 per-provider 预算 —— 取小即可。
       */
      const policy = this.contextPolicy()
      const budget = effectiveBudget({
        configured: policy.maxTokens,
        physical: info?.hardTokens ?? null,
        softRatio: policy.softRatio,
      })
      if (budget.unusable) {
        // 窗口比输出上限还小：这条通道根本跑不了。说清楚，别让她按 0 预算空转。
        this.hostLog('warn', `当前端点没有可用输入预算（窗口≈输出上限），上下文无法裁量：${budget.configured} 配置 / 物理上限 0`)
        return
      }
      // 预算被压过一次：留一句日志，换 provider 后"她怎么忽然爱交接了"能查到出处。
      if (budget.clamped && !this.budgetClampNoted) {
        this.budgetClampNoted = budget.effective
        this.hostLog('warn', `阶段预算被物理窗口压低：配置 ${budget.configured} → 生效 ${budget.effective}（软阈值 ${budget.soft}）`)
      }
      const soft = budget.soft
      if (est <= soft) {
        this.pressureWarned = false
        this.budgetClampNoted = 0
        return
      }
      if (!this.pressureWarned) {
        this.pressureWarned = true
        core.injectInternal?.(
          `【上下文压力】这一轮结束时约 ${Math.round(est)} token，超过软阈值 ${Math.round(soft)}`
          + `（阶段预算 ${Math.round(budget.effective)} × ${policy.softRatio}`
          + (budget.clamped ? `；配置写的是 ${budget.configured}，但当前模型只装得下 ${budget.effective}` : '')
          + `）。先自己把要紧的记下来——`
          + '下一轮还超就交接，把更早的对话换成一份笔记。',
        )
        return
      }
      /**
       * 停摆期不请求交接（2026-11-14 实测补的）：
       * 交接本身要叫一次模型写笔记。402 时那次调用**必然再失败**，
       * 线上日志已见 `00:08:33 402` 紧接 `00:08:36 上下文交接完成` —— 白花一次请求。
       * 等通道恢复（cost-today verdict 不再是 stalled/throttled）再交接，顺序不会因此乱。
       */
      try {
        const c = readCostToday({ dataDir: path.join(this.memoryDir, 'data') })
        if (c.verdict === 'stalled-auth' || c.verdict === 'throttled') {
          this.hostLog('warn', '上下文已超软阈值，但上游不通，这次先不交接（交接本身要叫一次模型，会再失败）')
          return
        }
      } catch { /* 读不到成本账就按原逻辑走：不把"读不到"变成"不交接"的理由 */ }
      const handed = core.requestContextHandoff?.() === true
      if (handed) this.pressureWarned = false
    } catch (e) {
      this.hostLog('warn', `上下文压力裁量失败（不阻断主循环）：${String((e as any)?.message ?? e)}`)
    }
  }

  /**
   * 交接：把上一段上下文压成一份笔记，**交回空尾**。
   *
   * 这里是 `context.keepRatio` 唯一的读取点，也是"压缩到底有没有发生"的唯一开关。
   * 不实现它时 Core 走机械重建（按物理上限从尾部留），交接等于没压——
   * 2026-11-23 那 40 次「交接完成」全是这种假交接。
   *
   * 交完之后 session 里只剩：system 前缀 + 一句醒来话 + 这份笔记。
   * 笔记预算 = 阶段预算 × keepRatio（线上 500000 × 0.4 = 200000），
   * 所以计数会真的掉到预算量级，而不是又一次贴在 500k。
   *
   * 笔记同时落盘到 `memory/handoffs/`：主人能在日记旁边直接读到"她交接过什么"，
   * 而不是只能从日志里猜。
   */
  async onHandoff(snapshot: ReadonlyArray<unknown>, _ctx: { hardTokens: number | null }): Promise<{ tail: unknown[] | null; trim?: boolean }> {
    const policy = this.contextPolicy()
    // 笔记预算跟着物理窗口走：本地 160k 模型上 keepRatio 0.4 → 64k 笔记，
    // 那反而比要压的上下文还大。取小，跟 onBatchEnd 的口径一致。
    const budget = effectiveBudget({
      configured: policy.maxTokens,
      physical: _ctx?.hardTokens ?? null,
      softRatio: policy.softRatio,
    }).effective
    const noteBudget = Math.max(1024, Math.floor(budget * (Number(policy.keepRatio) > 0 ? Number(policy.keepRatio) : XIAOYU_CONTEXT_DEFAULTS.keepRatio)))

    let note
    try {
      note = renderHandoffNote(snapshot as ReadonlyArray<NoteRecord>, { budgetTokens: noteBudget, now: new Date() })
    } catch (e) {
      // 渲染失败不能变成"不交接"：交回空尾也比把 500k 原样留下强。
      this.hostLog('warn', `交接笔记渲染失败，改为只清空不带笔记：${String((e as any)?.message ?? e)}`)
      this.pressureWarned = false
      return { tail: [] }
    }

    const stamp = handoffStamp(new Date())
    const rel = path.join('handoffs', `${stamp}.md`)
    try {
      const abs = path.join(this.memoryDir, rel)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, note.text, 'utf8')
      this.lastHandoffFile = rel
    } catch (e) {
      this.hostLog('warn', `交接笔记落盘失败（不影响交接）：${String((e as any)?.message ?? e)}`)
    }

    this.pressureWarned = false
    this.budgetClampNoted = 0
    this.hostLog('info', `上下文交接：笔记 ${note.tokens} tok（预算 ${noteBudget}）· 收 ${note.kept} 条 · 丢 ${note.dropped} 条 · ${this.lastHandoffFile ?? '未落盘'}`)

    // 笔记作为外部事件投递进新 session 的第一批。
    try {
      this.core?.injectExternal?.(note.text, 'handoff-note')
    } catch { /* 投递失败不影响交接本身 */ }
    return { tail: [] }
  }

  /**
   * 发请求前的成本硬闸（2026-11-23，主人："成本根本没拦住"）。
   *
   * 这是**唯一一处**会因为钱而拒绝发请求的地方。以前只有 `onBatchEnd` 的"提醒"，
   * 提醒不是闸门：11-06 那天 517.5M 输入 token 全程零拒绝。
   *
   * 三条判据都在 `decideSpend` 里（日预算 / 单次上限 / 连败停机），这里只负责
   * 把读数喂进去、把拒绝留痕。拒绝时返回 `allow:false`，Core 不会再发这一次请求。
   */
  onBeforeRequest(ctx: { outboundTokens: number; round: number }): { allow: boolean; reason?: string } | void {
    try {
      const caps = this.budgetCaps?.() ?? {}
      const provider = this.activeProviderName()
      const d = decideSpend({
        dataDir: path.join(this.memoryDir, 'data'),
        requestTokens: Math.max(0, Math.floor(Number(ctx?.outboundTokens) || 0)),
        caps,
        provider,
      })
      if (!d.allow) {
        // 拒绝要留痕：面板上"为什么她不动"必须能追到这条。
        this.hostLog('warn', `成本闸拒绝发请求：${d.reason}`, {
          event: 'spend-blocked',
          usedToday: d.usedToday, dailyCap: d.dailyCap, requestTokens: d.requestTokens,
          perRequestCap: d.perRequestCap, consecutiveFailures: d.consecutiveFailures, round: ctx?.round,
        })
        return { allow: false, reason: d.reason }
      }
      // 快到顶的那一次也留一句（放行）：撞线之前就该在日志里有前兆。
      if (d.usedToday + d.requestTokens > d.dailyCap && d.dailyCap > 0) {
        this.hostLog('warn', `接近日预算：${d.reason}`)
      }
      return { allow: true }
    } catch (e) {
      // 闸门自己坏了不能堵死她：记一条，按放行走（宿主侧也会兜这个异常）。
      this.hostLog('warn', `成本闸读数失败，本轮按放行：${String((e as any)?.message ?? e)}`)
      return { allow: true }
    }
  }

  /** 当前端点名（readCostToday / decideSpend 按它过滤，换端点后不被上一个端点的账吓住）。 */
  private activeProviderName(): string | undefined {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.memoryDir, 'config.json'), 'utf8'))
      return typeof j?.activeProvider === 'string' ? j.activeProvider : undefined
    } catch {
      return undefined
    }
  }

  private toolDefs(): CorticoToolDef[] {
    return this.hub.tools().map((t) => toCorticoToolDef(t as never))
  }

  declareSessions(): unknown[] {
    const self = this
    return [
      {
        id: MAIN_SESSION,
        label: 'main',
        rounds: () => ({ soft: self.rounds.soft, hard: self.rounds.hard }),
        persistent: true,
        receivesEvents: true,
        /**
         * **主人的话要落在 user 消息正文里，不是 sidecar**（2026-11-05，批次 10 · F3）。
         *
         * 宿主默认 `eventDelivery: 'tool'`（loop.ts:628），于是外部事件被写成
         * `function_call` + `function_call_output` 的"事件帧"，user 那一格里
         * 只剩下能力包注入的状态块。线上抓到过一条：**861 字的 user 消息里，
         * 主人的原话一个字都没有**，全是我方注入的情绪/状态/最近发生/记得/关联记忆。
         * 结果就是主人问一句，她回"待着，不动"——她不是在敷衍，
         * 是那句话没落在她当作"对方在跟我说话"的位置上。
         *
         * 定成 'user' 之后事件正文直接进 user 消息（loop.ts:714 renderEventLines），
         * 和 cormini 那类内建 bot 的对话形态一致。
         */
        eventDelivery: 'user',
        tools: () => self.toolDefs(),
      },
      {
        /**
         * 睡前的反思（主人拍板：反思花模型钱）。
         *
         * 单独一个 session 的理由：它**不能进主对话**——
         *   · `persistent: false` → 跑完就散，不留痕在会话里；
         *   · `receivesEvents: false` → 不会把主人的消息、她的心跳灌进去；
         *   · 轮数比主会话小（soft 2 / hard 3）：反思是"想一想"，不是"接着聊"。
         *
         * 工具只给她自己那几把（记忆/日记），**没有 B 站那把**——
         * 她半夜想东西，绝不能顺手把稿子发出去。
         */
        id: DREAM_SESSION_ID,
        label: 'dream',
        rounds: () => ({ soft: 2, hard: 3 }),
        persistent: false,
        receivesEvents: false,
        tools: () => self.toolDefs(),
      },
    ]
  }

  /** Persona 页与 Memory 页：三个能力包的面板都归这里。 */
  webUi(): unknown {
    const panels = this.hub.panels().map((p) => ({
      id: p.id,
      title: p.title,
      description: p.description,
      // 宿主只在 panel.getMethods 里列出的方法上放行 GET（见 Cortico src/web/webui-pages.ts:323）
      getMethods: Object.values(p.methods)
        .filter((m) => m.verb === 'GET')
        .map((m) => m.name),
      methods: Object.fromEntries(
        Object.values(p.methods).map((m) => [
          m.name,
          {
            name: m.name,
            verb: m.verb,
            summary: m.summary,
            writable: m.writable,
            invoke: (args: unknown) => m.invoke(Array.isArray(args) ? (args[0] ?? {}) : (args ?? {})),
          },
        ]),
      ),
    }))
    return {
      label: '小鱼',
      panels,
      /**
       * 可清除存储清单：宿主在**装配期**收这一份（`src/bot.ts` 的 webUiStorage），
       * 于是它出现在 WebUI 的「数据清理」里，主人能看见"她攒了哪些东西、能清哪一项"。
       *
       * 以前这里没声明 → cap-vision 那三项（视觉配置 / 拼图产出 / 运行记录）
       * **声明了但宿主不认**（声明在能力包这一层，转接头没往上带），
       * 于是它们是死的：清单里不出现，清了也没人管。
       */
      storage: this.hub.storageParts(),
      /**
       * 可编辑的固定提示词（人设正本）。
       *
       * 以前这两份（CONSTITUTION.md / ORIENTATION.md）**只能手改文件**：
       * 主人在 WebUI 的「系统提示词」页签里看不到它们，也改不了。
       *
       * 现在声明给宿主（`promptDocs`）：
       *   · `path` —— 包内正本（读这一份）；
       *   · `deploymentPath` —— 部署覆盖（`~/.xiaoyu-home/xiaoyu/prompts/<name>`），
       *     宿主保存时写这里，**不动代码包里的正本**（否则升级会覆盖主人的微调）。
       * 这与 `personaText()` 的读法一致：部署覆盖优先，否则用包内正本。
       */
      promptDocs: [
        {
          key: 'persona.CONSTITUTION',
          title: '我的宪法',
          description: '她是谁、有哪些铁律、记忆观是什么。这几段决定她的底线，改动会立刻影响她的每一轮。',
          path: path.join(PERSONA_DIR, 'CONSTITUTION.md'),
          deploymentPath: path.join(this.memoryDir, 'prompts', 'CONSTITUTION.md'),
        },
        {
          key: 'persona.ORIENTATION',
          title: '这一轮怎么做',
          description: '每一轮的开场说明：她现在该用什么姿态、怎么回应。',
          path: path.join(PERSONA_DIR, 'ORIENTATION.md'),
          deploymentPath: path.join(this.memoryDir, 'prompts', 'ORIENTATION.md'),
        },
      ],
      invoke: async (panel: string, method: string, args: unknown[]) => {
        const p = panels.find((x) => x.id === panel)
        if (!p) throw new Error(`Unknown panel "${panel}"`)
        const m = p.methods[method]
        if (!m) throw new Error(`Unknown method "${panel}.${method}"`)
        return await m.invoke(args)
      },
    }
  }
}
