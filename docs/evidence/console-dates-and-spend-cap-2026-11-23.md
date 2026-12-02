# 2026-11-23 · 压缩/成本/日志/控制台四件事的修复证据

四个问题出自同一次线上事故（402 欠费）。共同点：**功能"配了"，但没有读取点或没有拒绝路径。**
逐条给"修前怎么坏的 / 修法 / 判据 / 复现命令"。

---

## ① 压缩从来没发生（keepRatio 空旋钮）

**修前**：`grep -rn "onHandoff" packages/` → **0 命中**。小鱼没有 `Persona.onHandoff`，
Core 拿到 `{ tail: null }` 后按**物理上限**从尾部重建（`loop.ts` 的 `clampTail` / `rebuildTail`）——
500k 上限裁完还是 500k。

逐字节反证（同一份 α≈40 万 token 快照）：
```
原文 403190 → 线上实际"交接后" 403190  压缩率 100.0%
```

线上旁证：`~/.dsh/bili-whale/control/cortico.log` 里 40 条「上下文交接完成」，
之后 `estTokens` 仍是 500222 / 500606；四行自锁报错（行 29898 / 30781 / 31066 / 31429）：
「上一批按计数强制交接后,计数仍越过模型上下文上限…不再按计数收束或强制交接」。

**修法**：
- `packages/adapters/cortico-bot-xiaoyu/src/handoff-note.ts` —— 笔记预算 = `阶段预算 × keepRatio`，
  从最新往回装，装不下的老条目只记条数；system / reasoning / head / 上一份笔记都不收。
- `XiaoYuPersona.onHandoff` —— 交**空尾**，笔记落 `memory/handoffs/YYYYMMDD-HHMMSS.md`，
  同时 `injectExternal(..., 'handoff-note')` 送进新 session 第一批。
- 物理窗口变小时笔记预算跟着压低（`effectiveBudget` 取小），本地 160k 模型不会被 200k 预算撑爆。

**判据**：
```
node --test --test-reporter=tap packages/adapters/cortico-bot-xiaoyu/tests/handoff-note.test.mjs
node --test --test-reporter=tap packages/adapters/cortico-bot-xiaoyu/tests/handoff-behavior.test.mjs
```
- 10 条 + 6 条全绿。
- 反向验证：把 `onHandoff` 改名后，行为测试 **6/6 全红**（`persona.onHandoff is not a function`）。
- 交完留下的量必须 < 原文一半、且落在 `keepRatio` 预算内；改 `keepRatio` 留下量跟着变。

---

## ② 成本零拦截（只有显示，没有闸门）

**修前**：`cost-today.ts` 只**读**账；`onBatchEnd` 只有一句"超软阈值就提醒"。
11-06 那天 3211 次调用 / 517.5M 输入 token / 89 次 402，**全程没有一处代码拒绝请求**。

**修法**：
- `packages/capabilities/cap-state-rhythm/src/spend-cap.ts` —— 三条判据：日预算 / 单次输入上限 / 连败停机。
- 宿主 `host/cortico/src/core/loop.ts` 在 `llm.respond` 之前调 `persona.onBeforeRequest()`，
  `allow:false` 就**这一次不发**，记 `event: 'spend-blocked'`。
- `budget-config.ts` 让三条上限上「配置」页签（现读，改完下一轮生效，默认 300 万 tok / 40 万 tok / 3 次）。

**判据**：`node --test --test-reporter=tap tests/spend-cap.test.mjs` → 11/11 绿。
覆盖：到线拒绝、单次 70 万拒绝、连 3 次 402 拒绝、成功一次清零、昨天花费不算今天、
换端点不串账、0=不限、账文件不存在放行。

---

## ③ 日志看不见日期、单文件不按天

**修前**：`host/cortico/src/core/util.ts` 只切 `record.ts.slice(11, 23)`（`HH:MM:SS`），
跨月单文件分不出哪行是哪天；所有会话追加进同一个 `cortico.log`。

**修法**：
- 日志行改成 `MM-DD HH:MM:SS`。
- `scripts/start-cortico.mjs` 从固定 `cortico.log` 改成 `cortico-YYYY-MM-DD.log`；老单文件保留不删不写。
- 新增 `scripts/ops-log-gc.mjs`：默认 dry，`--apply` 才删，只删过期（默认 30 天）的，不碰今天、
  不碰 `cortico.log` / `proxy.log`、坏日期宁可留着。

**判据**：`node --test --test-reporter=tap tests/log-retention.test.mjs` → 6/6 绿。

---

## ④ 控制台看不见日期与方向

**修前**：`host/cortico/src/web/client/features/live/timeline.ts` 的 `tag()` 只打
`data-item-type/id`；记录里明明有 `context.ts`（入库 ISO 时刻），一个字节都没上页面。

**修法**：
- `tag()` 加 `data-ts` + `title`；USER / ASSISTANT 消息头加 `HH:MM` 徽标（`.ts-chip`）。
- **跨天插一条 sticky 日期线**（`.divider.daydivider`），翻到哪一天一眼能看到。

**判据（真浏览器，Chrome DevTools MCP，dev-webui 夹具页）**：

页面 `http://127.0.0.1:8849/#/live` 的 DOM 实测：
```json
{
  "dayDividers": ["2026-11-21", "2026-11-22"],
  "chipCount": 5,
  "chips": [
    {"t":"23:50","title":"2026-11-21 23:50:00"},
    {"t":"23:50","title":"2026-11-21 23:50:05"},
    {"t":"23:50","title":"2026-11-21 23:50:20"},
    {"t":"23:50","title":"2026-11-21 23:50:30"},
    {"t":"09:12","title":"2026-11-22 09:12:00"}
  ],
  "tagged": 9
}
```
—— 两条日期线、5 个时刻徽标、9 条记录带 `data-ts`，跨天分隔真的渲染出来了。

> 夹具（`scripts/dev-webui.ts` 的 `fixtureSession`）以前一个 `ts` 都没有，
> 所以这条路在开发页面上永远测不到；本次同时给夹具补了跨两天的时刻。

---

## 全量门禁

```
npm run gates
```
- 测试：1106 项 / 通过 1103 / 失败 0 / 跳过 3
- 分层、语法、文档卫生、教训账、漂移、状态根、路径、消费者：全绿

---

## 仍然没做的（别当成已修）

1. **`actions.ndjson` 在 11-07 至 11-21 零条**（11-06 有 226 条，11-22 只有 3 条）。
   这是行动账本身断档，跟日志分文件无关；改采集面属存储合同变化，按 AGENTS.md 要另起提案。
2. **线上实例还没重启**：新代码要 `node scripts/start-cortico.mjs` 才生效，
   且重启会接管 7799 与 pid——这一步等主人点头。
