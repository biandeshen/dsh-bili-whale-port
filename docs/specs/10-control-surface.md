# 10 · 控制面总则

> 只写成立的机制；案卷在 `docs/attic/`，不作施工依据。行数按 2026-11-07 工作区核对。
> 这份是其余九份面板条目的对齐尺：**"页面上有"不等于"代码在读"**。

## ① 现在是什么

一个面板要走五层才出现在浏览器里：

```
能力包 panels() 声明            packages/kernel/persona-core/src/capability.ts:101-106（面板）/ :92-99（方法：verb + writable）
  ↓ 契约校验                    capability.ts:134-165（:145 只校验 configSchema 是 object；:156-162 强制"每面板至少一个 POST writable"）
world/bot 包浏览器端注册表      packages/adapters/cortico-world-bilibili/src/webui/client.ts:15-23（5 块）
                                packages/adapters/cortico-bot-xiaoyu/src/webui/client.ts:13-22（6 块合成一个 bundle）
  ↓ 服务端转接                  packages/adapters/cortico-adapter/src/index.ts:107-122（GET 方法白名单 :113-120）、:127-146（找不到面板/方法给可读错误）
宿主路由                        E:/WorkSpace_Qoder/Cortico-up/src/web/server.ts:2361-2390（invoke）、:2397-2406（**args 必须是数组**）、:2408-2409
  ↓                             src/web/webui-pages.ts:312-339（GET 只放 panel.getMethods 点名的方法）
前端渲染                        src/web/client/webui-pages/loader.ts:85（import 产物）→ :121-127（`bundle.panels[panelId]` 缺则报错卡）
                                src/web/client/webui-pages/host.ts:240-298（选面板 :271、`impl.mount` :294）、:217-231（**失败隔离成错误卡**）
```

三件套（busy / confirm / 失败可见）全在 `actionButton` 一处实现：`packages/shared/webui-helpers/src/webui-helpers.ts:103-189`。
控件普查（逐文件 `grep -c`，范围 `packages/cap-*/src/webui/client.ts`；world/bot 的注册表文件是纯组装、0 控件）：

| 类别 | 数量 | 分布 |
|---|---|---|
| `actionButton` | **50** | bilibili 22 · memory 13 · journal 5 · state-rhythm 5 · vision 3 · media 2 |
| 裸 `ui.button` | **7** | 全在 `packages/capabilities/cap-journal/src/webui/client.ts` |
| `ui.input` / `ui.select` / `ui.textarea` / `ui.checkbox` / `sliderField` | 23 / 5 / 7 / 4 / 4 | 见同上口径 |
| **合计可点/可填控件** | **100** | — |

服务端侧同一口径数出来：**12 面板 / 53 方法 / 31 个 `writable`**（`grep -c "verb: '"`、`grep -c "writable: true"` 逐包相加）。

## ② 真值在哪

| 参数 | 定义与读取点 | 配置键 | 面板/宿主位置 |
|---|---|---|---|
| `writable` | 声明 `capability.ts:92-99`；读点 `packages/adapters/cortico-adapter/src/index.ts:113-120`（GET 白名单） | 无 | 宿主 `webui-pages.ts:322-327` |
| `mutatesState` | 声明在各能力包工具里；读点 `packages/adapters/cortico-adapter/src/index.ts:73`（打 `act`/`read` 标签）、`:77`（写路径旁路去重） | 无 | 无（标签本身不上面板） |
| `busyLabel` | `webui-helpers.ts:103-189`（`:137-143` 换文案并 disable） | 无 | 按钮自身 |
| `argsFactory` | `webui-helpers.ts:163-166`（点击时才算参数，算错也 catch） | 无 | 按钮自身 |
| `preRun` | `webui-helpers.ts:155-158`（返回一句话=中止但照样进消息行） | 无 | 按钮自身 |
| `after` | `webui-helpers.ts:175`（拿返回值做局部更新） | 无 | 按钮自身 |
| `configGroups` | 本仓声明 `packages/adapters/cortico-bot-xiaoyu/src/cortico-definition.ts:114-119`（＋ `memory-config.ts`、`tick-config.ts`、`context-config.ts`）；宿主收拢 `Cortico-up/src/bot.ts:938-947`、校验 `src/extensions/dry-mount.ts:422-425`、渲染 `webui-pages/host.ts:400-402` | 宿主 `config.json` | 宿主「配置」页 |
| `x-hot` | 宿主唯一消费者 `src/web/client/features/config/view.ts:589`、`:621-628`（false → 打"需重启"标） | 无 | 只作用于 configGroups |
| `webUiClient` | 构建时写入/删除 `scripts/build-webui.mjs:85-87`（扩展包）、`:90-92`（能力包删键） | 包 `package.json` | 宿主按 `EXTENSION_ASSET_PREFIX` 发（`src/extensions/manifest.ts:213-221`） |
| `cache`（产物不可变） | 宿主 `src/web/server.ts:2500-2511`（`maxAge:'1y', immutable:true`，注释 `:2498`"换版本即换 URL"） | 无 | URL 里的版本号段 |
| `cost`（当日读数） | `packages/capabilities/cap-state-rhythm/src/cost-today.ts:51`、`costSummary :121`；挂进 day 面板 `packages/capabilities/cap-state-rhythm/src/index.ts:545-551`；前端照抄 `packages/capabilities/cap-state-rhythm/src/webui/client.ts:403-407` | 无 | 「她的一天」 |

## ③ 失败与边界

- **找不到面板/方法给的是可读错误**，不是 500 空响应（`packages/adapters/cortico-adapter/src/index.ts:138`、`:142`）。
- **面板 mount 抛错被宿主隔离成错误卡**（`webui-pages/host.ts:217-231`）——一屏坏不会带崩整站，但**也不会有人主动告诉你**：它只在页内。
- **`args` 不是数组直接被宿主拒**（`web/server.ts:2401-2404`），`call()` 已经把对象包成 `[obj]`（`webui-helpers.ts:80`）——绕过 `call()` 自己发请求的地方要自己守这条。
- **失败不被自己的刷新擦掉**：`actionButton` 先存失败、`after` 跑完再回写消息行（`webui-helpers.ts:144-148`、`:177-180`；注释记的是 2026-11-04 真浏览器踩坑）。
- **`ok:false` 当失败显示**，不当成功（`webui-helpers.ts:168-170`）。
- **取消 = 这屏无事发生**：confirm 在清消息行**之前**（`:152-153`）。
- **不污染 ②**：面板方法是现读服务端状态，页面上没有"改了没落"的中间态——除了滑块类控件在保存前的值只存在于 DOM（见 ⑤ 第 1 条 vision 的重跑坑）。

## ④ 操作面

主人：宿主 WebUI 的「小鱼 · 鱼缸」世界页与「配置」「存储」页；能力包面板 12 块。
**发布前置（硬性，不是建议）**：改过任何面板客户端源码（各包的 `packages/cap-*/src/webui/client.ts`）→ 必须 `node scripts/build-webui.mjs`（内容哈希写进版本 patch 位，`scripts/build-webui.mjs:79-84`）→ **重启宿主**（版本在启动期读进 `webUiAssets`，`Cortico-up/src/extensions.ts:313-322`）→ 浏览器拿到的是新 URL；
漏掉任一步，`immutable` 缓存（`web/server.ts:2500-2511`）会让页面继续用旧 bundle，表现就是**面板空白或行为与源码不符**。
这一条今天只能靠 `node scripts/check-live-drift.mjs` 手动跑（第 3 节 `:223-265` 比的是 import 闭包 mtime，`:264` 产物比源码旧即 bad）。
`npm run gates` 从 2026-11-07 起末尾多了一条 `node scripts/check-doc-hygiene.mjs`（`package.json` 的 `gates`）——文档违规会直接把整批验收变红。
**只有 CLI**：待放行队列批量放行（见 06 ⑤ 第 10 条）；`node scripts/audit-controls.mjs` 是控件普查入口，不是操作入口。

### 停机与自启：2026-11-23 起默认不自启

主人 2026-11-23 指令：「把小鱼停了…别乱启动…为啥要开机自启动？给我停了」。

**当前状态（2026-11-23）**：7799 停、进程 0；注册表 `HKCU\...\Run` 的
`WhaleCortico`（`start-cortico.cmd`）与 `WhaleDayWatchdog`（`start-day-watchdog.vbs`）**已删除**
（原值备份 `docs/evidence/autostart-removed-2026-11-23.json`）。
**重启机器不会再拉起小鱼**；要跑必须人手动 `node scripts/start-cortico.mjs`。

mimo 供应商同步停用：`~/.xiaoyu-home/providers/mimo` → `mimo.DISABLED-20261123`，
`activeProvider` → `lmstudio`（本地）。**TTS 仍有一条直连 `api.xiaomimimo.com` 的旁路没挡住**
（`packages/capabilities/cap-media-studio/src/vendor/tts.mjs:87`，key 在 `~/.local/share/mimocode/auth.json`），
详见 `docs/evidence/incident-stop-and-disable-2026-11-23.md`。

判据（现在跑）：
```
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'cortico|xiaoyu|day-watchdog' } | Measure-Object | % Count"   # 0
powershell -NoProfile -Command "(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run').WhaleCortico"   # 空
ls ~/.xiaoyu-home/providers/   # 只有 lmstudio / opencode-go / mimo.DISABLED-20261123
node -e "console.log(require(process.env.USERPROFILE+'/.xiaoyu-home/xiaoyu/config.json').activeProvider)"   # lmstudio
```

### 回滚：出问题退回哪个人格、用哪条命令、数据在哪（2026-11-12 落盘）

以前这份计划只存在于 `scripts/start-cortico.mjs` 的注释里，而注释不是回滚计划。现在写在这。

**退回谁**：部署名 `mybot`、代码包 `cormini` —— 2026-11-04 搬家**之前**那个人格。**不是**线上的 `xiaoyu`（`cortico-bot-xiaoyu` + 能力包）。

**数据在哪**（都不在任何 git 树里，凭据跟着数据走、不进仓）：

| 东西 | 落点 | 核对 |
|---|---|---|
| 回滚部署根 | `~/.xiaoyu-home/rollback/deployments/{mybot,providers}` | 703 文件 / 187 目录，逐文件 sha256 与源全等 |
| 会话与记忆 | 同上 `mybot/data/`（682 文件，含 `runs/r-*/transcript.jsonl`） | 同上 |
| 人设两文件 | 同上 `mybot/prompts/ORIENTATION.md`、`mybot/workspace/CONSTITUTION.md` | 同上 |
| 端点凭据 | 同上 `providers/{mimo,opencode-go}/.env` | 同上（**永不进仓、永不进备份包**） |
| 哈希清单 | `~/.xiaoyu-home/rollback/rollback-manifest.json`（私有） | 由核对脚本生成 |
| 旧克隆独占的扩展包 | `~/.xiaoyu-home/rollback-extensions/`（4 包 + `fflate`，157 文件） | 逐文件 sha256 核过；见下面「前置」 |
| 每日备份里的旧人格档案 | 包内前缀仍是 `cortico/deployments/mybot/…`，恢复时落回上面的回滚部署根 | `scripts/ops-backup.mjs` 的 `roots.cortico` 取回滚根的上一级 |

**宿主代码树在哪**：只认 `CORTICO_ROOT`（进程环境）或本仓 `.env`，**没有硬默认**，缺了就明确报错 —— `scripts/lib/host-root.mjs` 是唯一答案，门禁 `scripts/check-cortico-paths.mjs` 禁止任何脚本再指向第二宿主克隆。回滚点位置同理：`XIAOYU_ROLLBACK_ROOT` 可覆盖，缺省即上表。

**命令（按顺序，前两条只读）**：

1. 核对回滚点没被改坏（只读，写一份私有清单）：
   `node scripts/verify-rollback-point.mjs --src=<源部署根>` → 退出 0 才算全等；`--dest` 缺省取 `rollbackRoot()`。
2. 只读演练：宿主能不能装载这个人格（**不起进程、不占端口、不投事件**）。在宿主检出目录里跑：
   `CORTICO_HOME=C:/Users/Administrator/.xiaoyu-home/rollback/deployments node --import tsx src/launcher.ts --list` → 应只打印 `mybot`；
   同环境 `--json` → 该部署 `bot=cormini`、`displayName=小鱼`、**无 `problem` 字段**。
3. 真回滚（**会接管 7799 与同一个 pid 文件，所以必须先停线上实例**）：
   `CORTICO_HOME=C:/Users/Administrator/.xiaoyu-home/rollback/deployments CORTICO_BOT=mybot node scripts/start-cortico.mjs`
   **前置：`rollback/deployments/providers` 必须在**（2026-11-14 实测：只拷 `mybot` 时报
   `activeProvider="opencode-go" 在 providers 段里不存在(现有: 无)` 直接退出 1）。完整回滚根是
   `~/.xiaoyu-home/rollback/deployments/{mybot,providers}` 两棵；演练记录见
   [`liveness-and-orphan-2026-11-14.md`](../evidence/liveness-and-orphan-2026-11-14.md) §3.2。
4. 回滚后想再回来：停掉回滚实例，`node scripts/start-cortico.mjs`（缺省即 `~/.xiaoyu-home` + `xiaoyu`）。
5. 档案恢复（默认 dry，只报告会覆盖/新建哪些）：`node scripts/ops-backup.mjs --restore <备份目录>`；加 `--apply` 才写盘，写前当前状态另存到 `<备份根>/pre-restore-<ts>/`。

**前置（不补就会缺一块能力）**：回滚配置启用 `bili-account` 与 `selfkit` 两个世界（`figure`/`pet-diary` 是 `enabled:false`）。
`bili-account` 由 live 宿主已装的 `cortico-world-bilibili` 提供；`selfkit` 来自扩展包 `cortico-world-selfkit-alont1`，**live 宿主没装** —— 不补装会报 `World: selfkit 不可用`（宿主对缺世界是非致命的：收集进 `missing[]` 继续跑，但那一块能力就是没有）。
保留件在 `~/.xiaoyu-home/rollback-extensions/`；这 5 个包都是 npm 上 MIT 发布的、且在宿主 `extensions/market-catalog.json` 里，所以也可以重装而不是用保留件。**补装这一步没验证过。**

**已经验证过的 / 没验证过的（别把前者当后者）**：见 ⑤ 第 12 条。

## ⑤ 已知缺陷与验证方式

1. **"设计落地率"这类百分比不写进本仓文档**（它不可复现）；可复现的是控件与方法的对账：**100 个控件 / 50 个 `actionButton` / 7 个裸按钮 / 53 个方法（31 writable）**。
   复现（自己数一遍）：
   `for p in cap-bilibili cap-journal cap-media-studio cap-memory cap-state-rhythm cap-vision; do f=packages/$p/src/webui/client.ts; [ -f $f ] && echo "$p AB=$(grep -c 'actionButton(' $f) BTN=$(grep -c 'ui\.button(' $f) INPUT=$(grep -c 'ui\.input(' $f) SELECT=$(grep -c 'ui\.select(' $f) TA=$(grep -c 'ui\.textarea(' $f) CHK=$(grep -c 'ui\.checkbox(' $f) SL=$(grep -c 'sliderField(' $f)"; done`
   注意 `scripts/audit-controls.mjs` 报的是 10 面板 / 45 方法 / 27 writable：差值来自它对 `methods: panelMethods`（`packages/capabilities/cap-vision/src/index.ts:471` 变量间接引用）与 journal `feedback-triage` 的解析盲区，**该脚本自己在 `:16-17`、`:264` 已声明正则口径不可全信**。
2. **真浏览器测试实际 0 个**：`tests/dom/` 那 9 个跑的是自建 `FakeEl`（定义 `tests/helpers/panel-harness.mjs:14-99`，`isConnected` 是为脏守卫专门补的 `:77-85`）。
   （2026-11-12 校准：原为 10 个，第 10 个 `tank-smoke` 用 `node:vm` 跑旧面板的 tank.html，随旧面板整棵树一起删除。）
   复现：`grep -rn "playwright\|puppeteer\|chrome-devtools\|jsdom" package.json tests scripts | wc -l` → 0；`ls tests/dom | wc -l` → 9。
   弱断言现存样本（渲染对了也测不出内容错）：`tests/dom/memory-history-rollback.test.mjs:67`、`:155`、`:173` 只断 `!textContent.includes('undefined')`；
   `tests/dom/b13d-ui-fixes.test.mjs:172`、`tests/dom/her-day-panel.test.mjs:213`、`:231` 靠 placeholder 文案子串定位控件——**文案一改测试即瞎**。
   复现：`grep -rn "includes('undefined')" tests/dom | wc -l`。
3. **`configSchema` 与 `x-hot` 双绝缘**：能力包里 12+ 处 `x-hot` 标注（如 `packages/capabilities/cap-bilibili/src/index.ts:388-406`）**没有任何消费方**；
   宿主全文 grep `configSchema` 0 命中，`x-hot` 只作用于 configGroups（`Cortico-up/src/web/client/features/config/view.ts:589`、`:621-628`）。
   后果：面板上"热生效"的承诺在契约里没有实现路径。复现：`grep -rn "configSchema" E:/WorkSpace_Qoder/Cortico-up/src | wc -l` → 0。
4. **空旋钮两只（新发现，本轮只登记）**：`cap-journal` 的 `defaultPageBudgetChars`/`defaultDaysPerPage`（`packages/capabilities/cap-journal/src/index.ts:272-286`）
   有 schema 有 `x-hot`，但 `getDiary` 硬编码 `days:7 / budget:8000`（`:489-491`）；`cap-state-rhythm` 的
   `checkIntervalMinMinutes`/`checkIntervalMaxMinutes`/`defaultMode`（`:311-334`）全包内除类型声明 `:108-110` 与 defaultConfig `:337-339` 外无读取点，
   真实节拍在 `packages/adapters/cortico-bot-xiaoyu/src/tick-config.ts:20`、`:46`。复现：`node scripts/check-doc-hygiene.mjs`（R3 只抓 specs ② 里点名的，这两只等被写进 ② 时才会被抓——所以 04 与 01 的 ② 不列它们，见本条）。
5. **脏守卫还有两块面板整块裸奔 + checkbox 全灭**：`tankPanel`（`packages/capabilities/cap-state-rhythm/src/webui/client.ts:112`）与
   `journalBoardPanel`（`packages/capabilities/cap-journal/src/webui/client.ts:15`）没有 `createDirtyGuard`；
   `webui-helpers.ts:241` 的 `watch()` 只支持 `{value}` 字符串比较，**4 个 checkbox（vision `:179`、bilibili `:860`、memory `:254`、journal `:229`）天然在守卫盲区**。
   复现：`grep -c "createDirtyGuard" packages/capabilities/cap-state-rhythm/src/webui/client.ts packages/capabilities/cap-journal/src/webui/client.ts`（前者只在 dayPanel 出现，后者 0）。
6. **有 `writable` 方法、页面无入口**：`composePrompt`（`packages/capabilities/cap-media-studio/src/index.ts:373-377`）。复现：`grep -c composePrompt packages/capabilities/cap-media-studio/src/webui/client.ts` → 0。
7. **死 helper 与死 import**：`textField`（`webui-helpers.ts:363-371`）全仓 0 调用，但 `packages/capabilities/cap-memory/src/webui/client.ts:8` 仍 import 它。
   复现：`grep -rn "textField(" packages/*/src/webui/client.ts | wc -l` → 0。
8. **审计工具的四条 R5 全是假阳性**：`setTuning`/`cleanupSheets`/`rerun` 真实存在于 `packages/capabilities/cap-vision/src/index.ts:386/:420/:442`，
   `replyFeedback` 在 `packages/capabilities/cap-journal/src/index.ts:187-188`。把它当缺陷清单用之前先复核（本轮已复核）。复现：`node scripts/audit-controls.mjs | grep R5`。
9. **新队列逐条放行的设计是对的，但"批量"这个词在面板里不存在**：全仓 `releaseAll`/`批量` 只出现在注释里
   （`packages/capabilities/cap-bilibili/src/webui/client.ts:285`、`packages/capabilities/cap-bilibili/src/domain/write-gate.ts:309`、`:465`——那两处防的是"主人随手全放"把过期稿放飞）。
   复现：`grep -rn "releaseAll\|releaseMany" packages/capabilities/cap-bilibili/src | wc -l` → 0；逐条放行的入口在 `packages/capabilities/cap-bilibili/src/webui/client.ts:336`。
10. **`call()` 无 busy**：只有 `actionButton` 有重入闸门（`webui-helpers.ts:127`、`:131-143`），`call()`（`:72-88`）没有——
    面板里所有"非按钮触发"的调用（下拉即改、翻页）连点会并发打服务端。复现：`sed -n '72,88p' packages/shared/webui-helpers/src/webui-helpers.ts`（看函数体内无 running 标志）。
11. ~~旧面板体系与 Cortico 契约并行~~ **已关闭（2026-11-12）**：旧独立面板（8447/8448 的 server.js 与 views/tank.html）
    曾与 Cortico 面板契约并行存在于仓内，属契约外的渲染面。整棵 `panel/` 树连同它的冒烟测试已删除，
    现在仓内只有能力包 `webui/client.ts` 这一套渲染面。删除清单见 [`legacy-refs-2026-11-12.md`](../evidence/legacy-refs-2026-11-12.md)。
    复现：`git ls-files panel | wc -l` → 0；`grep -rn "tank.html" tests scripts packages | wc -l` → 0。
12. **回滚只做过只读演练，没真起过那个人格**（2026-11-12，④ 的回滚计划配套）。
    已验证：703 文件 / 187 目录逐文件 sha256 与源全等；宿主 `--list` 只打印 `mybot`、`--json` 报 `bot=cormini` 且**无 `problem`**；线上部署根 `--list` 仍只有 `xiaoyu`（回滚容器没污染线上 listing）。
    **没验证**：真起进程、模型调用、B 站读写、`selfkit` 扩展补装、7799 与 pid 文件的交接。所以"回滚可用"目前只成立到"宿主装载得起来"这一层。
    另：保留件 `cortico-world-figure` 装载探针失败（`fflate` 解析不到），但它在回滚配置里 `enabled:false`，不阻塞回滚。
    复现：`node scripts/verify-rollback-point.mjs --src=<源部署根>`（退出 0 才算全等）；`node scripts/check-cortico-paths.mjs`（退出 0）；`node --test tests/cortico-paths.test.mjs`（8 条，其中 4 条是故意违规必须判红）。
13. **线上人格的对话全文不在每日备份里**（本轮只登记）：`scripts/ops-backup.mjs` 的目录源只有回滚点那条 `mybot/data/runs`，线上 `~/.xiaoyu-home/xiaoyu/data/runs` 不在清单里——备份天天绿，丢的却是**现在**这个人格的历史。改采集面属存储合同变化，先提案再动。
    复现：`grep -n "'runs'" scripts/ops-backup.mjs`（只有一条，指向回滚点）；`ls ~/.xiaoyu-home/xiaoyu/data/runs | wc -l`（线上真有多少 run）。
14. **跨宿主只验证过 Cortico —— 本仓唯一的跨宿主验证登记处**（2026-11-13，主人拍板三连第二件配套）。    当前口径（降级版，逐字写在 `README.md` 顶部与 `VISION.md` 落点表后）：接口已做宿主无关设计，
    **但只有一个真实宿主被验证过**；未通过最小宿主验证前不宣称「可安装到任意底座」。
    **已量到的**：整个 `packages/` 树 0 个 `cortico/*` 模块说明符（唯一命中是 `persona-core/src/capability.ts:6` 的注释）；
    `cortico-adapter/src` 两文件 517 行、0 条 import/require，`PanelCtx` 只注入 DOM 根 + `invoke`（`webui-helpers.ts:55-63`）。
    **量翻的一条**：「模型由宿主发起」不成立 —— `cap-media-studio/src/vendor/tts.mjs:41` 自己 POST MiMo，
    链路 `index.ts:226` → `render.ts:10` → `tts.mjs:96`，key 取自本机凭据文件/`MIMO_API_KEY`，且 `:61` 明写不走 traffic 闸。
    **装载层三处真耦合**：宿主 `extensions/package.json` 绝对路径 link；`scripts/build-webui.mjs:24` 借隔壁 `Cortico-up` 的 esbuild（本仓无自己的）；
    本仓任何 package.json 都无 `engines`，`npm run gates` 写死 `--root ../Cortico-up`。
    **最小宿主（stub）验证的三条判据**（第三件；只实现四件事：模型发起 / 面板挂载点 / 状态目录 / 定时器；
    挂 6 个能力包 + `cortico-bot-xiaoyu`；**不许复制现有宿主代码进 stub、不许 mock 模型发起**）：
    ① 在 stub 上连续跑 24h；② `node scripts/outward-evidence.mjs --date=<验证日>` 退出 0（判据＝**对外凭据**，`life_do` 自记账不算）；
    ③「她的一天」「作息遥控台」「待放行队列」三页在**真浏览器**可用（`FakeEl` 不算）。
    **三条都还没跑**（MiMo 账户 402 欠费，真实模型调用与对外写当前无凭据 ⇒ ①② 属未验证，不许用候选输出顶替回执）。
    **内核归一的实测前置**（2026-11-13 量完，脚本在账）：宿主 `persona-core/src` 16 份 vs 本仓 21 份，15 份内容不同、1 份相同、宿主独有 0；
    宿主运行时不引用它（`src/` 命中 0），本仓 51 处 import 全是相对路径。宿主门禁 9 文件/90 用例跑的是旧副本，指向本仓真内核后 **86 过 4 红**，
    （本仓 `packages/kernel/persona-core/tests/` 有 90 个内核用例全绿：5 份与宿主副本逐字节相同、`voice-brief` 仅 fixture 路径不同、
    `budget`/`retrieval`/`rhythm` 是本仓更新版、`activity-decision`/`capability` 本仓独有。所以「搬测试」不需要做。）
    4 红全在作息（恢复速率 / 评估间隔 30–90s / 第四驱动 activityDrive / 单日醒数）——逐条归因为「旧副本落后于 2026-11-06 裁决」，非本仓 bug；
    旧参数下体力门 `tired` 拍数 0（从未触发），新参数下 2500/2880。**A 段（搬测试）实测不需要**（本仓已有 90 例），只剩 B 段（删宿主副本 + 防二次分叉门禁，需批准）。
    读数与复现命令见 [`host-claim-downgrade-2026-11-13.md`](../evidence/host-claim-downgrade-2026-11-13.md) ⑧⑨，
    探针 `docs/evidence/probes/kernel-fork-probe.mjs`、`rhythm-attrib.mjs`。
    证据落 `docs/evidence/`（gitSha + stub SHA + outward-evidence 原始输出 + 截图/DOM 断言），验过后才允许把宣称升级。
    复现（现在就能跑的只读测量）：`grep -rn -E "['\"]cortico/" packages/ --include=*.ts --include=*.mjs --include=*.js`（1 行注释）；
    `grep -rn "api.xiaomimimo.com" packages/`（tts.mjs:41）；`grep -rn '"engines"' --include=package.json . | grep -v node_modules | wc -l` → 0；
    `sed -n '19,33p' scripts/build-webui.mjs`。逐条读数见 [`host-claim-downgrade-2026-11-13.md`](../evidence/host-claim-downgrade-2026-11-13.md)。

15. **三个包有工具、零面板、零测试（2026-11-21 用 explore-capability-space 做全量盘点时量出来的）**。
    `cap-history`（5 工具 / 489 行）、`cap-console-image`（3 工具 / 198 行）、`cap-vision` 的 `see_video` 之外部分、
    `cap-journal` 的写入侧——**主人没有任何界面能看到它们是否在工作**。
    具体：`grep -rn "panels:" packages/capabilities/cap-history packages/capabilities/cap-console-image` → 0；
    `ls tests | grep -iE "vision|history|console"` → 0。
    这不是"功能做错了"，是**能跑但不可观测**：她调了 `history_page` 或 `console_see_image`，面板上什么都没有。
    判据（要补时照这个验）：每个"有工具"的包至少有一处可读面（面板或 `day` 面板里的一行），
    且有一条行为测试覆盖"调了之后留下了什么"。**没补之前不许在任何文档里说这些能力"可用"**——只说"已实现、未上控制面"。

16. **成本面板要的是分块占比，不是又一个总数（B22-P2 的规格，2026-11-21 定）**。    现在 `costSummary`（`packages/capabilities/cap-state-rhythm/src/cost-today.ts:241`）给的是一行总数：
    调用次数 / 付费 / 输入 token / 单次均 / 顶上限次数。**这不够**——[`TOKEN-ANATOMY-2026-11-06.md`](../attic/2026-11/TOKEN-ANATOMY-2026-11-06.md)
    已经量出 62 万里 65.9% 是工具结果回灌、前三块全是"她读自己"。总数看不出这件事，分块才看得出。
    复现（现在能看到的只有总数）：`grep -n "costSummary" packages/capabilities/cap-state-rhythm/src/cost-today.ts`。
    规格（照 dsh-context 的拆法，但我们只做对自己有用的那几刀）：
    - 维度：`工具结果回灌` / `既往 user 注入` / `function_call 参数` / `既往 assistant 输出` —— 与 `scripts/token-anatomy.mjs` 现有口径**必须一致**（不另立一套）。复现：`node scripts/token-anatomy.mjs --date=2026-11-06`。
    - 视图切换：`比前步 / 比前轮 / 当前`（dsh-context 有前两档，我们至少要"比上一轮"）。复现：`grep -n "比前\|prevRound\|delta" packages/capabilities/cap-state-rhythm/src/webui/client.ts`（当前 0 命中）。
    - 每个维度带**它与今天总花费的加权**，不是只给字符数——11-06 的教训：字符占比和成本占比差一倍以上，因为早写进去的内容被重送更多次。复现：`grep -n "costSummary" packages/capabilities/cap-state-rhythm/src/cost-today.ts`（当前只给一行汇总）。
    **不引入 LiteLLM**：它是"前面挂一个代理网关再记"（要跑 proxy、要有 DB），而我们的账已经在宿主 `usage.jsonl` 里，
    再挂一层代理等于为看账多一次转发风险。可借鉴的是它的**维度设计**（model / key / user / team + 自定义 tag），不是它的部署形态。

17. **三条"配了但没拦住"的死路，2026-11-23 一次性修掉（主人："功能全是摆设"）**。
    那天线上的事实：`【上下文压力】这一轮结束时约 729796 token，超过软阈值 425000`，
    之后仍一路 500k–730k 发请求直到 402。三条死路都不是"没配"，是**配了没有读取点**。

    **① 压缩从来没有发生（keepRatio 是空旋钮）**。
    `packages/adapters/cortico-bot-xiaoyu/src/` 里**根本没有 `onHandoff`**
    （修前 `grep -rn "onHandoff" packages/` = 0 命中）。Core 于是拿到 `{ tail: null }`，
    `loop.ts` 的 `clampTail` 走机械重建——**按物理上限从尾部留**，500k 裁完还是 500k。
    复现：`grep -rn "keepRatio" packages/` → 只有声明与注释，无读取点；
    逐字节反证：模拟"按物理上限裁"对大快照的压缩率是 **100.0%**（见 `tests/spend-cap` 与 `handoff-*` 的对照）。
    修法：新增 `packages/adapters/cortico-bot-xiaoyu/src/handoff-note.ts`（预算 = `阶段预算 × keepRatio`，
    从最新往回装，丢的老条目只记条数）+ `XiaoYuPersona.onHandoff` 交**空尾**并把笔记落 `memory/handoffs/YYYYMMDD-HHMMSS.md`。
    判据（`tests/handoff-behavior.test.mjs`）：交完 `tail` 必须为空、留下的量 < 原文一半且落在 `keepRatio` 预算内、
    改 `keepRatio` 留下量跟着变、笔记落盘可读。**把这 6 条在恢复前先跑去红**（改名 `onHandoff` 后 6/6 全红）。

    **② 交接后计数不降，Core 把闸永久关掉**。
    `loop.ts` 的 `exceededHardLimit()`：强制交接后仍 > hard 时置 `hardLimitUnreachable`，此后不再交接。
    日志实证（修前）：`cortico.log` 里 29898 / 30781 / 31066 / 31429 四行同一句
    「上一批按计数强制交接后,计数仍越过模型上下文上限…不再按计数收束或强制交接」，
    且 40 次「上下文交接完成」之后 `estTokens` 仍是 500222 / 500606。
    **这一条不单独改 Core**：①修好之后交接真的把计数压下去了，这个自锁不会再被触发（它本来就是为①的假交接兜底）。

    **③ 成本零拦截（只有显示，没有闸门）**。
    修前 `cost-today.ts` 只**读**账，`onBatchEnd` 只有一句"超软阈值就提醒"。
    11-06 那天 3211 次调用 / 517.5M 输入 token / 89 次 402，**全程没有一处代码拒绝过请求**。
    修法：`packages/capabilities/cap-state-rhythm/src/spend-cap.ts`（日预算 / 单次输入上限 / 连败停机三条）
    + 宿主 `loop.ts` 在 `llm.respond` 之前调 `persona.onBeforeRequest()`，`allow:false` 就**这一次不发**（`event: spend-blocked` 留痕）
    + `budget-config.ts` 让三条上限上「配置」页签（现读，改完下一轮生效，默认 300 万 / 40 万 / 3 次）。
    判据（`tests/spend-cap.test.mjs` 11 条）：到线拒绝、单次 70 万拒绝、连 3 次 402 拒绝、成功一次清零、
    昨天花费不算今天、换端点不串账、0=不限。

    **复现（现在就能跑的只读测量）**：
    `grep -rn "onHandoff" packages/adapters/cortico-bot-xiaoyu/src/`（修后 ≥1 处：接口 + 实现）；
    `grep -n "keepRatio" packages/adapters/cortico-bot-xiaoyu/src/cortico-persona.ts`（修后出现在 onHandoff 里）；
    `grep -n "onBeforeRequest" host/cortico/src/core/loop.ts host/cortico/src/core/types.ts`（修后各 1 处判断点 + 1 处声明）；
    `node --test --test-reporter=tap packages/adapters/cortico-bot-xiaoyu/tests/handoff-behavior.test.mjs tests/spend-cap.test.mjs`。

19. **改了宿主源码怎么办：走 `docs/patches/`，不是留脏工作树（2026-11-23 定）**。
    上面 17 条的修法里有两处**只能在宿主内改**（`loop.ts` 发请求前置钩子、`timeline.ts` 时间线日期），
    而 `host/cortico` 是别人的独立克隆、`.gitignore` 排除整棵 `host/`，仓库规矩是"我们一行都不改"
    （`scripts/setup-host.mjs` 顶部的注释与 `pull()` 的守卫都写着）。
    留脏工作树会让 `--pull` 永远失败，且换台机器/重克隆就没这些改动。

    修法：把宿主改动导成补丁，作为正式路径：
    `docs/patches/host-2026-11-23-spend-gate-and-dates.patch`（6 文件，sha256 前缀 `52f0fbb8bb77`），
    `scripts/setup-host.mjs` 新增 `--apply-patches` / `--revert-patches`（先 `--check` 再打；打不上**点名退出 1**，不静默跳过）。
    补丁说明与升级流程见 `docs/patches/README.md`。

    判据（可来回，且撤完必须干净）：
    ```
    node scripts/setup-host.mjs --revert-patches && git -C host/cortico status --porcelain   # 必须空
    node scripts/setup-host.mjs --apply-patches
    git -C host/cortico status --porcelain | wc -l                                            # =6（6 个文件）
    grep -c "onBeforeRequest" host/cortico/src/core/loop.ts                                   # ≥1
    ```
    **纪律**：升级宿主 = `--revert-patches` → `--pull` → `--apply-patches`；任何一步打不上就到人这儿，不许硬来。

    复现：`node scripts/setup-host.mjs --revert-patches`（撤完 `git -C host/cortico status --porcelain` 应为空）；
    `ls docs/patches/*.patch`；`grep -n "apply-patches" scripts/setup-host.mjs`。

18. **控制台与日志都看不见"哪一天"（2026-11-23 修）**。
    复现：`grep -n "data-ts\|daydivider\|ts-chip" host/cortico/src/web/client/features/live/timeline.ts`（修后各有命中）；
    `grep -n "record.ts.slice(5, 10)" host/cortico/src/core/util.ts`（修后 1 处，带月-日）；
    `grep -n "cortico-\${now.getFullYear()" scripts/start-cortico.mjs`（修后 1 处）。
    控制台每条消息原来**不渲染时间**：`host/cortico/src/web/client/features/live/timeline.ts` 的 `tag()` 只打 `data-item-type/id`，
    记录里明明有 `context.ts`（入库 ISO 时刻）却一个字节都没上页面。修：`tag()` 加 `data-ts` + `title`，
    USER/ASSISTANT 消息头加 `HH:MM` 徽标，**跨天插一条 sticky 日期线**（`divider daydivider`）——
    翻到哪一天一眼能看到，"还要往哪边翻"不再是猜。
    日志行原来只截 `HH:MM:SS`（宿主 `host/cortico/src/core/util.ts` 的 `record.ts.slice(11, 23)`），一个跨月单文件分不出哪行是哪天；
    修成 `MM-DD HH:MM:SS`。日志本身**按天一个文件**：`scripts/start-cortico.mjs` 从固定 `cortico.log` 改成
    `cortico-YYYY-MM-DD.log`，老单文件保留原样不删不写；清理只走 `scripts/ops-log-gc.mjs`（默认 dry，`--apply` 才删，只删过期的，不碰今天）。
    判据：`node --test --test-reporter=tap tests/log-retention.test.mjs` 6 条（两天各在各的文件、GC dry 不删、apply 只删过期、不碰 `cortico.log`/`proxy.log`、坏日期宁可留着）。
    **仍然缺的（登记，未做）**：`actions.ndjson` 在 11-07 至 11-21 **零条**（11-06 有 226 条、11-22 只有 3 条），
    这属于行动账本身断档，不是日志分文件能补的——按 AGENTS.md 的存储合同，另起提案。
