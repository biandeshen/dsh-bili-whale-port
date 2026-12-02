/**
 * cortico-bot-xiaoyu 的 Cortico 装载入口（BotDefinition，kind: "bot", api: 7）。
 *
 * 它是"她"这个人格在 Cortico 里的唯一入口：
 *   - 挂载三个对内能力包（状态作息 / 四层记忆 / 日记判断）为一个 Persona；
 *   - 声明她用到的渠道（控制台 + B站 + 音视频工作室）；
 *   - 把全局唯一的生活 tick 挂在 BotParts.onStart 上（框架原生的昼夜心跳位置）。
 */
import path from 'node:path'
import { homedir } from 'node:os'
// A3 已解除：CORE_DEFAULTS 本地副本在 persona-core（cortico-defaults.ts），
// 转接头对宿主保持「类型形状对齐 + 默认值本地持有」，不再 import 宿主模块。
import { CORE_DEFAULTS } from '../../../kernel/persona-core/src/cortico-defaults.ts'
import { XiaoYuPersona } from './cortico-persona.ts'
import { contextStageConfigGroup, XIAOYU_CONTEXT_DEFAULTS } from './context-config.ts'
import { tickConfigGroup, XIAOYU_TICK_DEFAULTS } from './tick-config.ts'
import { memoryConfigGroup, XIAOYU_MEMORY_DEFAULTS } from './memory-config.ts'
import { reflectionConfigGroup, XIAOYU_REFLECTION_DEFAULTS } from './reflection-config.ts'
import { budgetConfigGroup, XIAOYU_BUDGET_DEFAULTS, readBudgetCaps } from './budget-config.ts'
// 称呼的旧共享配置兜底（只读，不迁移不改写）。转接头之间互相认识是合法的，
// 能力包本身仍然宿主无关。
import { readLegacyIdentity } from '../../cortico-world-bilibili/src/legacy-identity.ts'

export const XIAOYU_MEMORY_NAME = 'MEMORY.md'

const TOOL_SUMMARIES: Record<string, string> = {
  mood_read: '读她当前的场值、情绪与成因',
  mood_apply: '记下事件引起的场值与心情变化（看完一条可给 keep/drop/unclear）',
  life_do: '做完一件小事后记一笔（7 类日常活动，都不需要凭据）',
  memory_remember: '记下一条新的记忆卡片',
  memory_recall: '按话题检索她的记忆库',
  memory_void: '作废一条记错的记忆（原文留痕，退出召回）',
  diary_read: '分页或按天/按小节读她的两本日记',
  diary_write: '向公开本或私人本写入一个小节',
  judgment_read: '读她的审美判断卡独立视图',
  judgment_write: '新增一张结构化判断卡',
  judgment_revisit: '复盘式练习取题器：把旧判断卡翻出来假设性重判（只读，不写任何账）',
  feedback_submit: '向主人的意见箱提交一条反馈',
  see_video: '看一段本地视频：只留画面真的变了的几帧，拼成几张图',
}

function defaultHomeDir(): string {
  return path.join(homedir(), '.xiaoyu-home')
}

export function createXiaoyuBotDefinition(homeDir: string) {
  return {
    id: 'xiaoyu',
    memoryName: XIAOYU_MEMORY_NAME,
    declares: ['console', 'bili-account', 'media-studio'] as const,
    defaults: () => ({
      ...structuredClone(CORE_DEFAULTS),
      displayName: '小鱼',
      web: { ...CORE_DEFAULTS.web, port: 7798 },
      paths: { memory: 'workspace', data: 'data' },
      rounds: { soft: 6, hard: 12 },
      // 上下文阶段预算：主人能在 WebUI 改，改完即生效（不必重启）。
      context: { ...CORE_DEFAULTS.context, ...XIAOYU_CONTEXT_DEFAULTS },
      // 心跳间隔：同样能在 WebUI 改，`tickDelayMs` 每拍现读。
      tick: { ...XIAOYU_TICK_DEFAULTS },
      // 记忆分层：核心常驻上限 / 活跃容量 / 归档阈值（现读，改完即生效）。
      memory: { ...XIAOYU_MEMORY_DEFAULTS },
      // 睡前的反思：**默认关**（要花模型钱，主人显式打开才开）。
      reflection: { ...XIAOYU_REFLECTION_DEFAULTS },
      // 成本硬闸：日预算 / 单次上限 / 连败停机（现读，改完下一轮生效）。
      budget: { ...XIAOYU_BUDGET_DEFAULTS },
      // 称呼：留空 = 沿用旧共享配置的 displayName，都没有就用内核默认「鱼片」。
      identity: { ownerName: '' },
    }),
    build(loaded: { config: Record<string, unknown>; memoryDir: string; rootDir?: string }) {
      // 部署目录才是她的家（数据、记忆、日记都在里面）；拿不到时才退回包默认家。
      const home = loaded.rootDir ?? homeDir ?? String(loaded.config?.homeDir ?? defaultHomeDir())
      // 心跳间隔从**部署配置**读，且每拍重读：主人在 WebUI 改了立刻生效，不用重启。
      const tickCfg = loaded.config?.tick as {
        intervalMinutes?: number | null
        minWakeGapMinutes?: number | null
      } | undefined
      // 上下文预算同理：每拍现读，WebUI 改完立刻生效。
      const ctxCfg = (loaded.config?.context ?? {}) as Partial<typeof XIAOYU_CONTEXT_DEFAULTS>
      // 记忆分层配置：同样现读（核心常驻上限 / 活跃容量 / 归档阈值）。
      const memCfg = (loaded.config?.memory ?? {}) as Partial<typeof XIAOYU_MEMORY_DEFAULTS>
      // 睡前反思配置：**默认关**（要花模型钱，主人显式打开才开）。
      const refCfg = (loaded.config?.reflection ?? {}) as Partial<typeof XIAOYU_REFLECTION_DEFAULTS>
      // 成本硬闸：日预算 / 单次上限 / 连败停机。现读，改完下一轮生效。
      const budgetCfg = loaded.config?.budget as Record<string, unknown> | undefined
      // 称呼：现读，主人在「心跳与作息」那组改完下一句就跟着走。
      const identCfg = () => (loaded.config?.identity ?? {}) as { ownerName?: string }
      const context = () => ({
        maxTokens: Number(ctxCfg.maxTokens) > 0 ? Number(ctxCfg.maxTokens) : XIAOYU_CONTEXT_DEFAULTS.maxTokens,
        softRatio: Number(ctxCfg.softRatio) > 0 ? Number(ctxCfg.softRatio) : XIAOYU_CONTEXT_DEFAULTS.softRatio,
        keepRatio: Number(ctxCfg.keepRatio) > 0 ? Number(ctxCfg.keepRatio) : XIAOYU_CONTEXT_DEFAULTS.keepRatio,
        firstTurn: ctxCfg.firstTurn === true,
      })
      const persona = new XiaoYuPersona({
        homeDir: home,
        rounds: { soft: 6, hard: 12 },
        context,
        // 称呼现读：新配置 `identity.ownerName` 优先，没配就桥接旧共享配置的 displayName。
        // 空值交给内核兜底（沿用「鱼片」），不在这里另编一个名字。
        ownerName: () => String(identCfg().ownerName ?? readLegacyIdentity().ownerName ?? ''),
        // 记忆分层配置现读：WebUI 改完立刻生效，不用重启。
        memoryConfig: () => ({
          residentCap: Number(memCfg.residentCap) > 0 ? Number(memCfg.residentCap) : XIAOYU_MEMORY_DEFAULTS.residentCap,
          activeCap: Number(memCfg.activeCap) > 0 ? Number(memCfg.activeCap) : XIAOYU_MEMORY_DEFAULTS.activeCap,
          archiveThreshold: Number(memCfg.archiveThreshold) > 0
            ? Number(memCfg.archiveThreshold)
            : XIAOYU_MEMORY_DEFAULTS.archiveThreshold,
        }),
        // 睡前反思配置现读：**默认关**。
        reflection: () => ({
          enabled: refCfg.enabled === true,
          maxPerDay: Number(refCfg.maxPerDay) > 0 ? Number(refCfg.maxPerDay) : XIAOYU_REFLECTION_DEFAULTS.maxPerDay,
          maxRounds: Number(refCfg.maxRounds) > 0 ? Number(refCfg.maxRounds) : XIAOYU_REFLECTION_DEFAULTS.maxRounds,
          minSleepHours: Number(refCfg.minSleepHours) >= 0
            ? Number(refCfg.minSleepHours)
            : XIAOYU_REFLECTION_DEFAULTS.minSleepHours,
        }),
        // 成本硬闸现读：缺键走默认（日 300 万 tok / 单次 40 万 / 连败 3 次停）。
        budgetCaps: () => readBudgetCaps(budgetCfg),
        tickDelayMs: () => {
          const m = tickCfg?.intervalMinutes
          // 分钟粒度太粗（主人 2026-11-06 拍板不限次后，评估节拍收紧到 30–90 秒级）。
          // 兼容小数：0.5 = 30 秒。0/null 仍表示关掉心跳。
          return m === null || m === undefined || !Number.isFinite(Number(m)) || Number(m) <= 0
            ? null
            : Math.max(20_000, Number(m) * 60_000)
        },
        // 两次真叫醒之间的最小间隔（抄上游 night.minGapMin 的硬下限）。每拍现读。
        // 0 / null / 非法 → 0（不限），与上游"0 不轮换"的语义一致：显式关掉就是不限。
        tickMinWakeGapMs: () => {
          const g = tickCfg?.minWakeGapMinutes
          if (g === null || g === undefined || !Number.isFinite(Number(g))) {
            // 配置里没写 → 用默认 10 分钟（上游默认值），而不是静默不限
            return XIAOYU_TICK_DEFAULTS.minWakeGapMinutes * 60_000
          }
          const n = Number(g)
          return n > 0 ? n * 60_000 : 0
        },
      })
      return {
        persona,
        onStart: () => persona.start(),
        onStop: () => persona.stop(),
        webUi: {
          // 主人的「配置」页签从这儿来（宿主 src/bot.ts:940 收拢 persona 的 configGroups）。
          // 以前这里是空的——所以她的页面上连配置页签都没有，"上下文长度设不了"。
          // 每组必须有**自己的 id**：宿主按 `body.group` 找组再按那一组的 schema 校验
          // （server.ts 的 POST /api/config）。两组共用 'xiaoyu' 时，心跳那一发会被
          // 当成上下文组校验 → 400「改不了」，2026-11-05 真浏览器点出来。
          configGroups: [
            contextStageConfigGroup('xiaoyu'),
            tickConfigGroup('xiaoyu-tick'),
            memoryConfigGroup('xiaoyu-memory'),
            reflectionConfigGroup('xiaoyu-reflection'),
            budgetConfigGroup('xiaoyu-budget'),
          ],
          // 阶段预算与软预警线：控制台页上下文圈的分母与黄线。
          status: () => {
            const c = context()
            return { context: { maxTokens: c.maxTokens, softRatio: c.softRatio } }
          },
        },
      }
    },
    describe: {
      tools: Object.entries(TOOL_SUMMARIES).map(([name, summary]) => ({
        name,
        summary,
        description: summary,
        parameters: { type: 'object', properties: {} },
        tags: [],
      })),
      memory: {
        form: {
          zh: '四层 Markdown 记忆卡片（核心常驻 / 近期活跃 / 远期归档 / 已作废）+ 两本日记 + 审美判断卡，全部在 workspace 里，由 Git 记账可回退。',
          en: 'Four tiers of Markdown memory cards plus two diaries and a judgment-card file, all under workspace/ with Git history.',
        },
      },
    },
  }
}

export default createXiaoyuBotDefinition(defaultHomeDir())
