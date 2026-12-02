# 宿主补丁（`host/` 是别人的克隆，我们尽量不改）

`host/cortico` 是 Pal-AI-Lab/Cortico 的独立克隆，`.gitignore` 排除了整棵 `host/`。
规矩是**我们一行都不改**，但有些能力只能改宿主才能做到——这种时候走补丁，不走脏工作树。

## 什么时候需要补丁

宿主没提供我们要的**扩展点**。例子：

| 需求 | 为什么只能改宿主 | 有没有别的路 |
|---|---|---|
| 发模型请求**之前**拦一次（成本硬闸） | `loop.ts` 里 `llm.respond` 前没有任何 Persona 钩子 | 没有。`onBatchEnd` 是**批结束**之后，拦不住这一次请求 |
| 时间线显示日期 / 时刻 | `timeline.ts` 的 `tag()` 不渲染 `context.ts` | 没有。能力包面板碰不到主时间线 |
| 日志行带日期 | `util.ts` 只切 `HH:MM:SS` | 没有。stdout 格式在宿主内 |

## 目录与命令

```
docs/patches/
  host-2026-11-23-spend-gate-and-dates.patch   # 6 个宿主文件
```

```bash
node scripts/setup-host.mjs --apply-patches    # 打（打不上的会点名退出 1）
node scripts/setup-host.mjs --revert-patches   # 撤（撤完工作树应干净）
node scripts/setup-host.mjs --pull             # 先撤补丁再拉，拉完再打回来
```

补丁按**文件名排序**打，所以带日期前缀。每条用 `--check` 先验：
打不上说明宿主换版本了，**不静默跳过**——点名 + 退出 1，等人复核。

## 当前这条补丁改了什么

`host-2026-11-23-spend-gate-and-dates.patch`（6 文件，sha256 前缀 `52f0fbb8bb77`）：

1. `src/core/types.ts` —— `Persona` 加可选 `onBeforeRequest?(ctx) => {allow, reason?}`。
   未实现时行为完全不变（老 bot / 测试不受影响）。
2. `src/core/loop.ts` —— `llm.respond` 之前调它；`allow:false` 时**这一次不发**，
   记 `event: 'spend-blocked'`，本批收束。
3. `src/core/util.ts` —— 日志行 `HH:MM:SS` → `MM-DD HH:MM:SS`。
4. `src/web/client/features/live/timeline.ts` —— `tag()` 加 `data-ts` + `title`；
   USER / ASSISTANT 消息头加 `HH:MM` 徽标；**跨天插 sticky 日期线**。
5. `src/web/public/styles.css` —— `.divider.daydivider` / `.ts-chip` 样式。
6. `scripts/dev-webui.ts` —— 开发夹具补跨天时间戳（否则日期线在开发页面上永远测不到）。

## 判据（补丁没白打）

```bash
# 补丁能来回
node scripts/setup-host.mjs --revert-patches && git -C host/cortico status --porcelain   # 空
node scripts/setup-host.mjs --apply-patches

# 宿主类型检查过
cd host/cortico && npx tsc --noEmit && npx tsc -p tsconfig.web.json --noEmit

# 真浏览器渲染出日期（dev-webui 夹具页）
cd host/cortico && CORTICO_PORT=8848 npx tsx scripts/dev-webui.ts
# 然后在页面上：document.querySelectorAll('.divider.daydivider') 应有 2 条
```

## 升级宿主时

1. `node scripts/setup-host.mjs --revert-patches`
2. `node scripts/setup-host.mjs --pull`
3. `node scripts/setup-host.mjs --apply-patches`
   - 打不上 → 说明上游动过这些文件，**逐条看**再决定是重写补丁还是放弃（比如上游自己加了前置钩子）。
4. `node scripts/build-webui.mjs` → 重启实例。
