# 06 · 音视频、控制台图片与跨域控制面（2026-11-29）

审计根：`E:/WorkSpace_Qoder/dsh-bili-whale`。只读代码、测试与历史证据；未启动实例、未调用模型、未跑测试、未改运行配置。行号为当前工作树读取值。

证据等级：**L1** 有实现代码；**L2** 有自动测试代码（不等于本轮通过）；**L3** 有历史集成/运行证据；**L4** 当前修订真机。本轮 **L4=0**；没有证据一律写“未测”。

## 一、功能点完整表格

### 1. 音视频出片主轴

| ID | 功能点 | 入口/触发 | 面板/配置 | 读写/外部/花钱边界 | 实现证据(file:line) | 测试证据 | 真机/历史证据 | 状态 | 已知问题 |
|---|---|---|---|---|---|---|---|---|---|
| M01 | TTS 合成计划 | `media_tts_preview`、面板试听、出片内部 | `media-studio.previewTts`；`configSchema.ttsProvider/ttsVoice/ttsStyle/ttsModel` | 写本地 mp3；MiMo 直连 HTTPS，可能计费；auto 失败转 edge-tts 外网 | `packages/capabilities/cap-media-studio/src/index.ts:228-259,375-413`；`src/render.ts:159-191,269-313`；`src/vendor/tts.mjs:71-75,91-127,147-190` | `tests/media-tts.test.mjs:9-36`（回退序、缺 key、不泄 key；未运行） | `docs/evidence/V1-VIDEO-SMOKE-2026-10-30.md:13,44`（历史 MiMo TTS） | 已实现，L1+L2；真实调用未测 | 工具/面板实际只走 auto；4 个 TTS 配置键无读取点；显式 provider 仅库函数可用 |
| M02 | 试听与页面播放 | 面板「试听配音」或工具调用 | `media-studio` 台词框、试听按钮 | 写 `out/tts-preview-*.mp3`；读文件后 base64 回传 `<audio>`；同 M01 外部/计费 | `packages/capabilities/cap-media-studio/src/index.ts:228-259`；`src/webui/client.ts:94-112` | TTS 单测见 M01；面板试听/单次点击无专门测试 | 未测 | 已实现，L1 | 服务端无 confirm/并发锁；仅 UI busy 闸；试听文件无清理；warnings 不上面板 |
| M03 | 配音用量入账 | MiMo 响应带 `usage` 时 | `WorldCtx.reportUsage`，无面板 | 读供应商 usage → 写宿主用量账；缺字段跳过并告警，不编 0 | `packages/capabilities/cap-media-studio/src/vendor/tts.mjs:114-127`；`src/render.ts:179-182,300-302`；`packages/adapters/cortico-world-media/src/cortico-world.ts:26-54,82-105,153-155` | 未测 | `docs/evidence/host-claim-downgrade-2026-11-13.md:241-288`：契约已追补，但真实 MiMo `usage` 未验 | 部分实现，L1；真实入账未测 | 宿主未注入则静默跳过；cache 缺失按全部 miss 记；供应商不返 usage 则无账 |
| M04 | 402/429 冷却与可见性 | MiMo 返回 402/429 | `listAssets.toolchain.ttsCooldown`；面板状态药丸 | 写 `out/.tts-cooldown.json`；402 冷却 6h、429 冷却 10min；auto 期间跳过 MiMo | `packages/capabilities/cap-media-studio/src/vendor/tts.mjs:24-68,164-190`；`src/index.ts:467-480`；`src/webui/client.ts:45-59` | 未测（本轮检索到的 TTS 测试未覆盖冷却） | `docs/evidence/reviews-2026-11/08-HANDOFF-402-STOPLOSS.md:10` 记录 6h 冷却代码；不是 TTS 真机回执 | 已实现，L1；真机未测 | 面板“可用”仍只代表 key 存在，不代表余额；edge 缺失时回退失败；出片 warnings 不显示 |
| M05 | 选底图、台词、BGM、时长 | 面板表单；`media_video_build(image,text,bgmId,durationSec)` | `media-studio` 下拉/文本框；媒体 9 键 schema | 读 assets/bgm；写成片目录与账本；BGM 无外部调用；TTS 另计费 | `packages/capabilities/cap-media-studio/src/index.ts:261-304,395-413`；`src/webui/client.ts:65-92,114-132` | `tests/media-bgm.test.mjs:22-44`（BGM 解析；未运行） | `docs/evidence/V1-VIDEO-SMOKE-2026-10-30.md:13,63`（历史 BGM/音轨） | 已实现，L1+L2 | 底图/BGM/时长脏守卫已接；BGM 空库仅 warn 且面板不显示；配置默认值不读 schema |
| M06 | 竖屏合成 | 面板「合成视频草稿」或 `media_video_build` | `media-studio.buildVideoDraft`；`videoWidth/videoHeight/defaultDurationSec` | 本地 ffmpeg 写 mp4；TTS 外部计费；无 B站外写（除非 push，但见 M09） | `packages/capabilities/cap-media-studio/src/index.ts:280-341`；`src/render.ts:95-243` | `tests/media-studio.test.mjs:13-38`（工具链与条件跳过 CLI plan）；`tests/vendor-video-studio.test.mjs:11-25`（哈希/依赖；均未运行） | `docs/evidence/reviews-2026-11/10-FULL-RESEARCH-REPORT.md:71,220,291`：历史 0 mp4、根因未定位 | 已实现，L1+L2；当前真机未测 | 实际默认硬编码 1080×1920、20s；台词超 5 行静默丢弃；TTS+2s 可把时长抬到 60s；无并发锁 |
| M07 | 双封面 | 非 `planOnly` 出片 | 无独立控件 | 写竖封面与横封面；本地 ffmpeg | `packages/capabilities/cap-media-studio/src/render.ts:226-260` | 未测（未检索到双封面行为测试） | `docs/specs/09-media-output.md:14-17,45-46` 记录历史修复；非当前真机 | 已实现，L1 | 横封面硬编码 1280×720；返回路径但不校验文件确实存在；面板无封面预览 |
| M08 | 草稿账本与文件列表 | `listAssets` 刷新 | `media-studio` 历史草稿文本列表 | 读 `video-drafts.json`；每次出片整本覆盖写；无删除 | `packages/capabilities/cap-media-studio/src/index.ts:155-169,336-341,461-483`；`src/webui/client.ts:134-142` | 未测 | `docs/evidence/one-repo-plan-2026-11-18.md:316`：历史“出片 0 个 mp4” | 部分实现，L1 | 坏 JSON 被当空表，下次写覆盖历史；无条数/体积水位；只有文本列表，无媒体预览、无 storageParts |
| M09 | 送 B站待放行队列 | 工具 `pushToQueue=true` | 工具参数；面板不发送 | 设计上写外部队列；实际装配未注入回调 | `packages/capabilities/cap-media-studio/src/index.ts:327-334`；`packages/adapters/cortico-world-media/src/index.ts:58-64`；`src/webui/client.ts:114-122` | 未测 | `docs/specs/09-media-output.md:83-86` 记录断接；当前代码仍断 | 断接，L1 | 传 true 也静默不送、不报错、不记 warn；面板描述仍宣称可送队列 |
| M10 | 工具链/凭据状态 | 面板刷新、环境提示词变量 | `listAssets`；无配置控件 | 只探 `<binDir>/ffmpeg(.exe)` 与 ffprobe；读 MiMo key 来源，不返回 key | `packages/capabilities/cap-media-studio/src/index.ts:141-150,431-480`；`packages/adapters/cortico-world-media/src/cortico-world.ts:137-150`；`src/vendor/tts.mjs:78-88` | `tests/media-studio.test.mjs:13-21`；`tests/media-tts.test.mjs:31-36`（未运行） | 未测 | 已实现，L1+L2 | 面板探测无 PATH 兜底，渲染 vendor 有 PATH/常见目录兜底，口径不一致 |
| M11 | 预演 `planOnly` | 面板方法参数；工具 schema 未暴露 | `buildVideoDraft.planOnly` | 本地校验/基础片段；不写成片账本；仍可能调用 TTS | `packages/capabilities/cap-media-studio/src/index.ts:261-304,336-341,523-537`；`src/render.ts:207-243` | `tests/media-studio.test.mjs:26-38`（条件跳过；未运行） | 未测 | 已实现但无工具入口，L1+L2 | 面板不发；`media_video_build` schema 无 `planOnly` |
| M12 | 立绘挑选/缩略图 | `portrait` 方法 | `media-studio.portrait`，无 UI | 读 assets；可写 `out/thumbs/*.320.jpg`；返回 data URL | `packages/capabilities/cap-media-studio/src/index.ts:185-226,486-513` | 未测 | 未测 | 已实现、无面板入口，L1 | 面板 client 未调用 `portrait`；注释仍写 420，实际 320 |
| M13 | 生图提示词预设 | `prompt-preset` 面板 | 独立面板；本地 presets/deploy override | 读 prompt 原料；保存/删除/导入导出写本地 JSON；复制仅浏览器剪贴板，不出图 | `packages/capabilities/cap-media-studio/src/index.ts:541-696`；`src/webui/client.ts:14,160` | 未测 | `docs/specs/09-media-output.md:56-79` 为历史面板说明；当前代码新增独立面板 | 已实现，L1 | `composePrompt` 虽标 `writable:true`，实现只读预览；旧 spec“无入口”已过时；原料正文仍只能改文件 |
| M14 | 媒体配置 schema | 宿主配置/装配 | 9 键：ttsProvider、ttsVoice、ttsStyle、ttsModel、bgmDefault、bgmVolume、defaultDurationSec、videoWidth、videoHeight | 声明/默认值；运行时不读 | `packages/capabilities/cap-media-studio/src/index.ts:344-373`；实际读取 `:282-304` | 未测 | `docs/specs/09-media-output.md:87-89` 记录宿主不消费的历史证据 | 空旋钮，L1 | 9 键均无读取点；`bgmDefault` 也未进面板默认值 |

### 2. 控制台图片

| ID | 功能点 | 入口/触发 | 面板/配置 | 读写/外部/花钱边界 | 实现证据(file:line) | 测试证据 | 真机/历史证据 | 状态 | 已知问题 |
|---|---|---|---|---|---|---|---|---|---|
| C01 | 控制台图片接收/清单 | 宿主 console 事件入库；World `start` 接 `store/blob/modelFacts` | `console-image` 声明面板；`consoleImage.source/inventoryMax` | 读宿主事件库与 blob；按 source 最近 200 事件、新→旧、handle 去重；无外部/模型调用 | `packages/adapters/cortico-world-console-image/src/index.ts:33-70,84-126,147-155` | 未测 | 未测 | 已实现，L1 | 依赖 World 已 start；未 start 时返回空/未知模型；本包无浏览器 client |
| C02 | 工具列清单 | `console_see_image()` 无 handle | 无面板方法直接等价；面板 `list` 为另一实现 | 只读事件库；返回文本清单 | `packages/capabilities/cap-console-image/src/index.ts:64-77,79-100` | 未测 | 未测 | 已实现，L1 | cap 内固定 `max=12`，不读 `ConsoleImageConfig.inventoryMax` |
| C03 | 取图与回执 | `console_see_image({handle})` | 无面板；配置 `inventoryMax` 不作用于单图 | 读 blob 字节；校验 image MIME；返回 `{text,blobs}`；本身不调用模型 | `packages/capabilities/cap-console-image/src/index.ts:96-143` | 未测 | 未测 | 已实现，L1；“下一轮可见”未验证 | 依赖宿主把 tool result blobs 注入下一轮；无行为测试/真机回执 |
| C04 | 模型接收能力判断 | 单图读取后 | 面板 `list` 返回 accepts | 读当前 model facts；不接收时只回文本，不塞字节 | `packages/capabilities/cap-console-image/src/index.ts:126-142`；`packages/adapters/cortico-world-console-image/src/index.ts:118-125` | 未测 | 未测 | 已实现，L1 | adapter 固定用 `accepts('image/png')` 代表所有 MIME |
| C05 | 面板清单/最大条数设置 | `console-image.list` / `setInventoryMax` | 声明面板，未进任何 webUi bundle | list 读；set 标 POST/writable | `packages/capabilities/cap-console-image/src/index.ts:147-181,183-197`；`packages/adapters/cortico-world-console-image/package.json:7`（无 webUiClient） | 未测 | 未测 | 声明存在、不可见，L1 | setter 只返回数字，不保存、不改变 cap 的 `max`；adapter 创建参数最多被 cap 再截到 12 |
| C06 | 控制台图片配置 | 部署 `cfg.consoleImage` | `source`、`inventoryMax` | 读部署配置；写行为仅见清单上限 | `packages/adapters/cortico-world-console-image/src/index.ts:167-177`；`packages/capabilities/cap-console-image/src/index.ts:52-62,187-194` | 未测 | 未测 | 部分生效，L1 | schema 的 `inventoryMax` 与运行时双口径；有效上限不高于 12，setter 无效 |

### 3. 13 块实际浏览器面板（每个 method 全列）

“实际浏览器面板”=有能力声明、且被某个带 `webUiClient` 的 bundle 注册。`R`=GET/只读，`W`=POST/writable；W 也可能同时触外部调用。

| ID | 功能点 | 入口/触发 | 面板/配置 | 读写/外部/花钱边界 | 实现证据(file:line) | 测试证据 | 真机/历史证据 | 状态 | 已知问题 |
|---|---|---|---|---|---|---|---|---|---|
| P01 | 收件箱 | B站世界页 `inbox` | methods：`list` R、`assignAction` W、`unblockUser` W；对应 `bili_inbox_read/bili_inbox_ack` 等 | 读站内信；写分派/黑名单；后续动作可能外写 B站并触发模型 | `packages/capabilities/cap-bilibili/src/index.ts:1053-1126`；`src/webui/client.ts:133-205`；`packages/adapters/cortico-world-bilibili/src/webui/client.ts:15-23` | 未测 | 未测 | 已实现，L1 | 非本主轴；外部副作用需按具体 action 再核 |
| P02 | 待放行队列 | B站世界页 `drafts-queue` | `list` R、`updateDraft` W、`release` W、`reject` W、`requestNew` W；写门/配额配置 | 本地队列读写；`release` 外写 B站；`requestNew` 可触发后续模型花钱 | `packages/capabilities/cap-bilibili/src/index.ts:1128-1199`；`src/webui/client.ts:274-380` | `tests/contract/draft-approve-panel.test.mjs` 存在；本轮未读/未跑 | 未测 | 已实现，L1 | 无批量放行；与 M09 的视频文件入口并不相通 |
| P03 | 看片偏好与屏蔽词 | B站世界页 `preferences` | `get` R、`set` W、`hits` R、`resetHits` W；偏好配置 | 本地偏好/计数读写；无直接外部调用 | `packages/capabilities/cap-bilibili/src/index.ts:1201-1274`；`src/webui/client.ts:419-549` | `tests/dom/pref-hits-panel.test.mjs` 存在；FakeEl，未运行 | 未测 | 已实现，L1 | checkbox 脏守卫历史缺陷见 spec 10；当前未复测 |
| P04 | 写作闸门策略 | B站世界页 `gate-policy` | `get` R、`set` W；门策略配置 | 写本地策略；控制未来 B站外写边界 | `packages/capabilities/cap-bilibili/src/index.ts:1276-1342`；`src/webui/client.ts:592-779` | 未测 | 未测 | 已实现，L1 | 策略热生效承诺依赖宿主；本任务未核宿主消费 |
| P05 | 账号连接/体检 | B站世界页 `connection` | `get` R、`bindCookie` W、`unbindCookie` W；凭据配置 | 读本地凭据状态；绑定校验可能外连 B站；解绑写本地 | `packages/capabilities/cap-bilibili/src/index.ts:1344-1462`；`src/webui/client.ts:826-903` | 未测 | 未测 | 已实现，L1 | 凭据不得进仓；真实绑定/解绑未测 |
| P06 | 她的一天 | Persona 页 `day` | `get` R、`wakeNow` W；状态/预算/上下文配置 | 读状态与成本；wakeNow 触发模型，可能花钱/402 | `packages/capabilities/cap-state-rhythm/src/index.ts:551-650`；`src/webui/client.ts:464-520`；`packages/adapters/cortico-bot-xiaoyu/src/webui/client.ts:13-22` | `tests/dom/her-day-panel.test.mjs` 存在；FakeEl，未运行 | `docs/evidence/console-dates-and-spend-cap-2026-11-23.md:44-53` 为成本闸历史证据，不是当前真机 | 已实现，L1 | 当前修订真浏览器未测；wakeNow 无成本确认 |
| P07 | 作息遥控台 | Persona 页 `tank` | `getSnapshot` R、`setFields` W、`wakeNow` W、`setMode` W、`setSleepWindow` W；tick 配置 | 写本地状态/作息；wakeNow 触发模型 | `packages/capabilities/cap-state-rhythm/src/index.ts:652-755`；`src/webui/client.ts:131-308` | 未测 | 未测 | 已实现，L1 | 历史 spec 记录整页无脏守卫；当前未复测 |
| P08 | 记忆中心 | Persona 页 `memory-center` | `list` R、`recallExplain` R、`coreReview` R、`activeReview` R、`create` W、`update` W、`void` W、`restore` W、`history` R、`checkpoint` W、`watermark` R、`rollback` W；memory 配置 | 本地 Markdown/Git/记忆账读写；无直接外部调用，召回内容后续进模型有 token 成本 | `packages/capabilities/cap-memory/src/index.ts:357-766`；`src/webui/client.ts:69-468` | `tests/dom/memory-center-edits.test.mjs`、`memory-history-rollback.test.mjs`、`recall-explain-panel.test.mjs` 存在；FakeEl，未运行 | 未测 | 已实现，L1 | `activeReview`、`watermark` 在 client.ts 未见直接调用；写方法无服务端 confirm |
| P09 | 日记判断卡 | Persona 页 `journal-board` | `getDiary` R、`saveDiarySection` W、`listJudgments` R、`upsertJudgment` W、`listFeedback` R、`replyFeedback` W；对应 `diary_read/diary_write/judgment_read/judgment_write/judgment_revisit` | 写本地日记/判断卡；无直接外部调用 | `packages/capabilities/cap-journal/src/index.ts:493-568`；`src/webui/client.ts:48-143` | `tests/dom/b13d-ui-fixes.test.mjs:40-67` 等存在；FakeEl，未运行 | 未测 | 已实现，L1 | 历史 spec 记录无脏守卫；当前未复测；后两个意见箱方法为兼容入口，当前 UI 不渲染 |
| P10 | 意见箱分诊台 | Persona 页 `feedback-triage` | `listFeedback` R、`replyFeedback` W；对应 `feedback_submit` | 读反馈；回复写本地/宿主事件；不直接外写 B站 | `packages/capabilities/cap-journal/src/index.ts:173-195,570`；`src/webui/client.ts:276,395` | `tests/dom/feedback-triage-panel.test.mjs` 存在；FakeEl，未运行 | 未测 | 已实现，L1 | 无真浏览器证据 |
| P11 | 视觉/看片记录 | Persona 页 `vision` | `getSnapshot` R、`setTuning` W、`listSheets` R、`sheetThumb` R、`cleanupSheets` W、`rerun` W；对应工具 `see_video`；vision 配置 | 读截图/拼图；写调参；删除超期拼图；重跑可能触发视觉处理/模型，外部边界未核 | `packages/capabilities/cap-vision/src/index.ts:323,362-466`；`src/webui/client.ts:38-193` | 未测 | 未测 | 已实现，L1 | `see_video` 本身不是 panel method；`listSheets` 在 client.ts 未见直接调用；重跑花费边界未核 |
| P12 | 音视频创作工作台 | 世界页 `media-studio` | `listAssets` R、`portrait` R、`previewTts` W、`buildVideoDraft` W；对应 `media_tts_preview/media_video_build`；媒体 9 键配置 | 试听/出片写本地并直连 TTS，可能计费；portrait 可写缩略图 | `packages/capabilities/cap-media-studio/src/index.ts:417-540`；`src/webui/client.ts:16-160`；`packages/adapters/cortico-world-media/src/webui/client.ts:15-18` | 媒体单测见 M01/M05/M06；无面板 DOM 测试 | 历史 0 mp4 见 M06；当前真机未测 | 已实现，L1+L2（仅底层） | `portrait` 无 UI；warnings/成片/封面无呈现；push 队列断接 |
| P13 | 生图提示词预设 | 世界页 `prompt-preset` | `listPrompts` R、`composePrompt` W、`setDeployOverride` W、`clearDeployOverride` W、`getLayers` R、`listPresets` R、`savePreset` W、`deletePreset` W、`importPresets` W、`exportPresets` R；无模型工具 | 读 prompt 库；写部署覆盖/预设 JSON；剪贴板/导出不出网、不出图 | `packages/capabilities/cap-media-studio/src/index.ts:541-696`；`src/webui/client.ts:14,160`；`packages/adapters/cortico-world-media/src/webui/client.ts:15-18` | 未测 | `docs/specs/09-media-output.md:56-79` 历史说明；非当前真机 | 已实现，L1 | `composePrompt` 的 writable 与只读实现不一致；prompt-preset.ts 本轮未逐行核 |

### 4. 已声明但无浏览器 client 的面板/无面板能力

| ID | 功能点 | 入口/触发 | 面板/配置 | 读写/外部/花钱边界 | 实现证据(file:line) | 测试证据 | 真机/历史证据 | 状态 | 已知问题 |
|---|---|---|---|---|---|---|---|---|---|
| N01 | `console-image` 面板 | World `webUi()` 声明 | `list` R、`setInventoryMax` W；`inventoryMax` | 本地读/伪写；无外部 | `packages/capabilities/cap-console-image/src/index.ts:147-181`；`packages/adapters/cortico-world-console-image/src/index.ts:137-145`；adapter package 无 `webUiClient` | 未测 | 未测 | 有声明、不可见，L1 | 不能据此宣称主人能在页面看到控制台图片 |
| N02 | `history` 面板 | cap-history `panels()` 声明 | `page` R、`search` R、`setPageSize` W；pageSize 配置 | 读历史；`setPageSize` 只返回数值，不持久化 | `packages/capabilities/cap-history/src/index.ts:130-191`；各 webUi bundle 未注册 history | `packages/capabilities/cap-history/tests/history.test.mjs:117-134` 只验方法存在，未验持久化；未运行 | `docs/specs/10-control-surface.md:203-210` 仍写 cap-history 零面板，已过时 | 有声明、不可见，L1 | 旧 spec 与当前代码冲突；不能算实际浏览器面板；pageSize 是空设置 |
| N03 | 工具无等价 panel method | `console_see_image` | 无；仅 N01 的 list/set | 读 blob；回执含二进制 | `packages/capabilities/cap-console-image/src/index.ts:79-145,147-181` | 未测 | 未测 | 工具已实现、不可观测，L1 | 下一轮可见无测试/历史回执 |
| N04 | 工具无等价 panel method | `see_video` | 无；P11 展示记录而非直接暴露 see_video | 本地视频抽帧；模型/外部边界未核 | `packages/capabilities/cap-vision/src/index.ts:323-362,364-466` | 未测 | 未测 | 工具已实现，L1 | 不能把 vision 面板存在等同于 see_video 有按钮 |
| N05 | 媒体方法无 UI | `portrait`、`planOnly`、`pushToQueue`、warnings、成片/封面预览 | P12 未提供上述入口 | 本地写/外部 TTS/队列断接 | `packages/capabilities/cap-media-studio/src/index.ts:486-537`；`src/webui/client.ts:94-142` | 未测 | 未测 | 无入口，L1 | 只能工具/API 或改文件；面板承诺强于实现 |

### 5. 五组配置项

| ID | 功能点 | 入口/触发 | 面板/配置 | 读写/外部/花钱边界 | 实现证据(file:line) | 测试证据 | 真机/历史证据 | 状态 | 已知问题 |
|---|---|---|---|---|---|---|---|---|---|
| G01 | 上下文与交接 | 宿主配置页；下一轮/交接读取 | `xiaoyu`：`maxTokens`、`softRatio`、`keepRatio`、`firstTurn` | 写部署 config；控制模型上下文与压缩，不直接外调；`firstTurn` 无生产读取点 | `packages/adapters/cortico-bot-xiaoyu/src/context-config.ts:50-99`；`src/cortico-definition.ts:78-93,150-156` | `tests/spend-cap.test.mjs`/`handoff-behavior.test.mjs` 见 spec 10 历史登记；本轮未跑 | `docs/evidence/console-dates-and-spend-cap-2026-11-23.md` 为历史事故/修复证据 | 部分已接线，L1 | 前 3 项有执行语义；`firstTurn` 完全未接线；当前修订真机未测 |
| G02 | 心跳与作息 | 宿主配置页；tick 每拍现读 | `xiaoyu-tick`：会话轮换天数、`minWakeGapMinutes`、`intervalMinutes`、称呼项 | 写部署 config；`wakeNow`/tick 后续可能触发模型花钱 | `packages/adapters/cortico-bot-xiaoyu/src/tick-config.ts:55-110`；`src/cortico-definition.ts:73-77,120-138` | 未测 | 未测 | 部分已接线，L1 | `intervalMinutes/minWakeGapMinutes/identity.ownerName` 有读取；`sessionRotateDays` 只有配置、算法与测试，无生产调用点 |
| G03 | 记忆分层与遗忘 | 宿主配置页；记忆操作现读 | `xiaoyu-memory`：`residentCap`、`activeCap`、`archiveThreshold` | 写部署 config；本地记忆容量/归档，无直接外部 | `packages/adapters/cortico-bot-xiaoyu/src/memory-config.ts:40-84`；`src/cortico-definition.ts:80-81,101-108,150-156` | 未测 | 未测 | 部分已接线，L1 | `residentCap/archiveThreshold` 有执行语义；`activeCap` 只影响水位，不阻止写入；当前真机未测 |
| G04 | 睡前的反思 | 宿主配置页；睡前现读 | `xiaoyu-reflection`：`enabled`、`maxPerDay`、`maxRounds`、`minSleepHours` | 写部署 config；开启后触发模型，可能花钱 | `packages/adapters/cortico-bot-xiaoyu/src/reflection-config.ts:37-89`；`src/cortico-definition.ts:82-83,109-117,150-156` | 未测 | 未测 | 部分已接线，L1 | 默认关；`enabled/maxPerDay/minSleepHours` 有执行语义；`maxRounds` 只写收线文案，不改变宿主轮数；真实模型调用未测 |
| G05 | 花多少就停 | 宿主配置页；每次请求前现读 | `xiaoyu-budget`：`dailyTokens`、`perRequestTokens`、`stopAfterFailures` | 写部署 config；硬闸阻止模型请求，不直接外部调用 | `packages/adapters/cortico-bot-xiaoyu/src/budget-config.ts:33-96`；`src/cortico-definition.ts:84-85,118-119,150-156` | spec 10 登记 `tests/spend-cap.test.mjs` 11 条；本轮未读/未跑 | `docs/evidence/console-dates-and-spend-cap-2026-11-23.md:44-53` | 已接线，L1 | 当前修订真机未测；TTS 直连不走该模型闸门 |

### 6. 运维脚本

| ID | 功能点 | 入口/触发 | 面板/配置 | 读写/外部/花钱边界 | 实现证据(file:line) | 测试证据 | 真机/历史证据 | 状态 | 已知问题 |
|---|---|---|---|---|---|---|---|---|---|
| S01 | 启动 Cortico | 手动 `node scripts/start-cortico.mjs` | 无面板；依赖 `CORTICO_ROOT`/env | **会**起 proxy/宿主进程、写 PID/日志；本轮未执行 | `scripts/start-cortico.mjs:44,72,104-110` | 未测 | `docs/specs/10-control-surface.md:69-81` 记录 11-23 停用自启 | 已实现，L1 | 默认不自启；启动即改变运行状态 |
| S02 | 防火墙启动包装 | `scripts/start-cortico-firewall.cmd` | 无 | 包装启动；具体防火墙/写边界本轮未读 | `scripts/start-cortico-firewall.cmd:1`（文件存在） | 未测 | 未测 | 仅清点，L1 | 不是 stop 脚本；未核内容 |
| S03 | 停止实例 | 人工停进程/pid | 无独立 stop 脚本 | 会终止进程；本轮未执行 | `scripts/` 清单未见独立 stop 文件；启动器写 PID 见 S01 | 未测 | spec 10 仅称“必须先停”，未给独立命令 | 缺专用入口，L1 | 不能把 S02 当停止脚本 |
| S04 | 构建 WebUI | `node scripts/build-webui.mjs [包名]` | 无面板；读包 `webUiClient` | **会**写 `dist/webui.js` 与 package.json；借宿主 esbuild | `scripts/build-webui.mjs:4-8,81,128-137` | 未测 | spec 10 记录改面板后必须构建+重启 | 已实现，L1 | 构建产物变更需重启宿主；本轮未执行 |
| S05 | 宿主补丁 | `setup-host.mjs --apply-patches/--revert-patches` | `docs/patches/*.patch` | **会**改宿主工作树；先 `git apply --check`，失败退出 | `scripts/setup-host.mjs:4-25,79,185-186` | 未测 | `docs/specs/10-control-surface.md:260-281` 历史补丁流程 | 已实现，L1 | 升级顺序：撤补丁→pull→打补丁；本轮未执行 |
| S06 | 日志 GC | `ops-log-gc.mjs [--keep=90] [--apply]` | 无 | 默认 dry；`--apply` 删除过期日志，不碰当天/旧单文件 | `scripts/ops-log-gc.mjs:4-6,19-20,63-65` | spec 10 登记 `tests/log-retention.test.mjs` 6 条；本轮未读/未跑 | `docs/specs/10-control-surface.md:283-294` | 已实现，L1 | 本轮未执行；真实保留周期未核 |
| S07 | 运行体检 | `scripts/cortico-health.mjs` | 无 | 体检入口；具体只读/写边界本轮未读 | `scripts/cortico-health.mjs:1`（文件存在） | 未测 | 未测 | 仅清点，L1 | 未核是否探活/外连/写状态 |
| S08 | 部署 preflight | `scripts/preflight.mjs [--json]` | 无 | **会**写临时探针再删除；不是严格只读 | `scripts/preflight.mjs:14,26` | 未测 | 未测 | 已实现，L1 | 本轮未执行 |
| S09 | 源码/产物漂移检查 | `check-live-drift.mjs [--verbose]` | 无 | 只判，不改任何东西 | `scripts/check-live-drift.mjs:12-13,27` | `tests/live-drift.test.mjs` 存在；未读/未跑 | spec 10 记录手动门禁 | 已实现，L1 | 只能发现漂移，不能自动构建/重启 |
| S10 | 离线媒体管线验证 | `verify-media-pipeline.mjs [--out] [--tts] [--push]` | 无 | **会**写临时/指定产物；`--tts auto/mimo/edge` 可外调并计费；`--push` 可外写 | `scripts/verify-media-pipeline.mjs:4` | 未测 | spec 10/09 记录历史用 `tts=none` 产出过 6s 成片+双封面 | 已实现，L1；历史 L3 | 本轮严禁执行；真实 TTS/推送未测 |
| S11 | 备份/恢复 | `ops-backup.mjs`；`--restore` 默认 dry，`--apply` 真写 | 无 | 备份写包；恢复默认只报告，apply 先另存现状态再覆盖 | `scripts/ops-backup.mjs:8-12,148-157,190,207,227-228` | `tests/ops-backup.test.mjs` 存在；未读/未跑 | `docs/specs/10-control-surface.md:91-131` 历史回滚证据 | 已实现，L1 | 线上人格 runs 是否入备份有历史遗留，见 spec 10⑤13 |
| S12 | 控件/方法普查 | `node scripts/audit-controls.mjs` | 无 | 只读统计，不是操作入口 | `scripts/audit-controls.mjs:1`；spec 10⑤1 记录正则盲区 | 未测 | `docs/specs/10-control-surface.md:135-138` | 已实现但口径不完整，L1 | 不能直接把脚本计数当面板真值 |

## 二、计数与口径差异

### 1. 工具

按当前 `tools()` 声明逐包计数，共 **37**：

| 包 | 工具数 | 工具 |
|---|---:|---|
| cap-bilibili | 18 | `bili_inbox_read`、`bili_inbox_ack`、`bili_feed`、`bili_seek`、`bili_debrief`、`bili_watch`、`bili_subtitles`、`bili_search`、`bili_comments`、`bili_whois`、`bili_dynamic_recent`、`bili_dynamic_draft`、`bili_dynamic_edit`、`bili_comment`、`bili_danmaku`、`bili_dm_reply`、`bili_like`、`bili_fav` |
| cap-memory | 4 | `memory_remember`、`memory_recall`、`memory_void`、`memory_supersede` |
| cap-journal | 6 | `diary_read`、`diary_write`、`judgment_read`、`judgment_revisit`、`judgment_write`、`feedback_submit` |
| cap-state-rhythm | 3 | `mood_read`、`mood_apply`、`life_do` |
| cap-vision | 1 | `see_video` |
| cap-media-studio | 2 | `media_tts_preview`、`media_video_build` |
| cap-console-image | 1 | `console_see_image` |
| cap-history | 2 | `history_page`、`history_search` |
| **合计** | **37** | 不含 Cortico 内置工具，不含 bot `describe.tools` 摘要重复计数 |

差异：bot 的 `TOOL_SUMMARIES` 只列 **13** 个 persona/world 工具摘要，且漏了 `memory_supersede`；它不是全仓工具总数（`packages/adapters/cortico-bot-xiaoyu/src/cortico-definition.ts:26-40,165-172`）。

### 2. 面板与方法

| 口径 | 面板 | 方法 | writable | 说明 |
|---|---:|---:|---:|---|
| **实际浏览器注册** | **13** | **64** | **37 标 W / 36 有明显写路径** | B站 5 + Persona 6 + media world 2；均有 webUiClient |
| 能力包另声明、无浏览器 client | 2 | 5 | 2 | `console-image`(2/1)、`history`(3/1) |
| **能力声明合计** | **15** | **69** | **39 标 W / 38 有明显写路径** | 不等于主人能在浏览器看到 |
| 旧 spec 10 登记 | 12 | 53 | 31 | 2026-11-07 口径，未含后续 prompt-preset/console/history 等变化 |
| `audit-controls.mjs` 旧登记 | 10 | 45 | 27 | 正则/间接引用盲区，spec 10 已声明不可全信 |

13 块实际面板的 method/标 W 明细：`inbox` 3/2、`drafts-queue` 5/4、`preferences` 4/2、`gate-policy` 2/1、`connection` 3/2、`day` 2/1、`tank` 5/4、`memory-center` 12/6、`journal-board` 6/3、`feedback-triage` 2/1、`vision` 6/3、`media-studio` 4/2、`prompt-preset` 10/6。合计 **64/37**；其中 `prompt-preset.composePrompt` 虽标 W，但实现只读，故“有明显写路径”为 36。

注册证据：`packages/adapters/cortico-world-bilibili/src/webui/client.ts:15-23`、`packages/adapters/cortico-bot-xiaoyu/src/webui/client.ts:13-22`、`packages/adapters/cortico-world-media/src/webui/client.ts:15-18`。`cortico-world-console-image` 与 `cap-history` 的 package 无 `webUiClient`，故不计入 13。

### 3. 配置

- Bot 五组配置共 **5 组 / 18 个控件**：上下文 4、心跳作息 4、记忆 3、反思 4、预算 3。证据：`cortico-definition.ts:150-156` 与五个 `*-config.ts`。
- 能力包另有 schema：媒体 **9** 键、控制台图片 **1** 键；不计入上述 18。媒体 9 键当前无读取点；控制台 `inventoryMax` 有双口径且 setter 不持久化。
- `writable` 是方法契约，不是“一定写成功”：`composePrompt` 与 `setInventoryMax` 都标 W，但当前实现不产生对应持久化；`history.setPageSize` 同样只返回数值。

### 4. 脚本

本轮清点 **12 个脚本文件**：启动 2、停止专用入口 0、构建 1、宿主补丁 1、日志 GC 1、体检/preflight 2、漂移检查 1、媒体验证 1、备份恢复 1、控件普查 1。分类互斥，合计 12。

### 5. 证据口径

- **L1**：本表所有“已实现/声明/断接”均有当前代码行。
- **L2**：TTS、BGM、media plan、vendor 完整性与部分 FakeEl DOM 测试存在；本轮未执行，不能写“通过”。
- **L3**：2026-10-30 视频冒烟、11-10/11-18 “0 mp4”、11-13 TTS 契约追补、11-23 成本闸/日志历史证据；均不是当前修订。
- **L4**：**0**。当前真机、真实 TTS 计费/402、控制台图片下一轮可见、13 面板真浏览器均未测。
