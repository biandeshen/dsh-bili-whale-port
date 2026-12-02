# 阶段 G 补测：MiMo-V2.6-Distill-Qwen-9B 与三模型对照

测量时间：2026-11-25 01:20–02:10
条件：ctx=32768（Agent）/ 65536（64K）/ 131072（128K）/ temperature=0 / `reasoning_effort=none` / Agent 最大 12 轮
证据等级：**本机真实测量**

模型身份（任务书 §九）：

```
基础模型：MiMo-V2.6-Distill-Qwen-9B（小米 MiMo V2.6 教师蒸馏到 Qwen3.5-9B 底座）
量化文件：MiMo-V2.6-Distill-Qwen-9B-Q4_K_M.gguf（bartowski）
文件大小：5,841,049,120 bytes（5.43 GiB）
SHA-256：4bca6f18c73f72270c7a20c2ea2bea581de8246e318714277120369d34048c81
推理框架：LM Studio 2.80.1 / llama.cpp CUDA12 / GPU 后端 sm_75
KV Cache：f16 统一，32,768 B/token
训练上下文：262,144（GGUF 自报）
```

## 一、架构同形：KV 预算无需重测

GGUF 元数据与 Qwen3.5-9B **完全同形**：

| 字段 | MiMo-V2.6-9B | Qwen3.5-9B |
|---|---|---|
| arch | qwen35 | qwen35 |
| blockCount | 32 | 32 |
| fullAttentionInterval | 4（→8 全注意力层） | 4（→8 层） |
| headCountKv / keyLength / valueLength | 4 / 256 / 256 | 4 / 256 / 256 |
| trainingContext | 262,144 | 262,144 |
| 权重 | 5.43 GiB | 5.24 GiB |

KV 缓存形状一致，故沿用 Qwen 已验证的显存边界（160K 满速 / 192K 溢出），未重复做档位扫描。

## 二、五阶段结果

| 指标 | Qwen3.5-9B | Gemma4-12B-QAT | **MiMo-V2.6-9B** |
|---|---|---|---|
| 兼容预检 | 4/4 COMPATIBLE | 4/4 COMPATIBLE | **4/4 COMPATIBLE** |
| 加载显存增量 | +6811 MiB | +8433 MiB | **+6228 MiB** |
| 64K 预填充 | 36.5s / 1648 tok/s | 64.0s / 957 tok/s | **39.6s / 1518 tok/s** |
| 64K 判定 | PASS | PASS | **PASS** |
| 128K 预填充 | 98.6s / 1232 tok/s | 188.9s / 657 tok/s | **153.3s / 793 tok/s** |
| 128K 判定 | PASS | **FAIL**（超 9s） | **PASS**（余量 26.7s） |
| 长上下文准确率 | 8/8 | 7/8 | **7/8**（见 §三） |
| Agent 通过 | 7/7 | 7/7 | **7/7** |
| Agent 工具调用总数 | 40 | 41 | **76** |
| Agent 总耗时 | 116s | 135s | **105s** |
| 解码速度（干净口径） | 58.97 tok/s | 50.86 tok/s | **59.05 tok/s** |

## 三、唯一错题 count-facts 是口径歧义，不是能力差距

三模型在这道「资料里有几种不同的档案编号」题上**答案各不相同**：

| 模型 | 答案 | 说明 |
|---|---|---|
| Qwen | 5 | 等于出题意图（5 个 `【档案 CODE】` 块） |
| Gemma | 11 | 偏离 |
| MiMo | **7** | **语料实际有 5 个 `【档案】` + 2 个 `【对照档案】REF-A7-2201/2207` = 7 个编号** |

判据写死为 `/5|五/`，只认 5。MiMo 答 7 符合「全量编号」口径，Gemma 答 11 两者都不符。故此题不能用于区分模型能力，MiMo 的 7/8 不应读成弱于 Qwen 的 8/8。

## 四、Agent 关键发现：代码能力不弱，工具调用格式是短板

MiMo 7/7 全通过，但**76 次工具调用里 51 次被白名单拒绝**（Qwen/Gemma 分别 0 次、3 次）：

```
MiMo 的 run_command 参数：{"command":"node calc.test.js"}        ← 整串塞进 command
正确格式（schema 要求）：  {"command":"node","args":["calc.test.js"]}  ← command 与 args 分离
```

后果：
- 全部 7 个任务**都没能自己跑测试**完成自检
- 6 个任务靠「代码一次写对」被 harness 独立验收器（`spawnSync node calc.test.js`）判 PASS
- 没有 `finish` 信号的任务全部撞满 12 轮上限（`finished:false`）

这是**模型对工具 schema 的遵循缺陷**，非 harness bug（另两模型同一 schema 传法正确）。在真实工作台里，这种格式错误会让 Agent 反复试错、烧 token——尽管 MiMo 因单轮更快（105s 总耗时最短）没有拖慢总时长。

## 五、BMS 评分（五场景）

| 场景 | Qwen3.5-9B | **MiMo-V2.6-9B** | Gemma4-12B |
|---|---|---|---|
| 综合通用 | 49.5 | **40.6** | 45.6 |
| **编码员工** | 58.2 | **47.4（第 3）** | **53.5（第 2）** |
| 长文档/仓库 | 62.7 | **53.2** | 53.9 |
| 陪伴/角色 | 43.1 | **39.1** | 39.1 |
| 成本优先 | 48.8 | **36.8** | 45.5 |

> 注：这是**加入阶段 G 加难版 + 修好 C4 工具成功率**之后的分数。
> **五个场景 MiMo 全部第 3。** 详见下方 §六.1 的 C4 修正说明。

## 五-B、C4 修正：旧评分把工具缺陷算成了满分

2026-11-25 发现评分系统有一处硬缺陷：C4「工具/Agent闭环」原版只看**任务通过率**，
三模型都 7/7 → 都拿满分。但任务书 §七 要求两个**独立**指标，旧版只做了"不必要调用率"
（且只对 restraint 一题计），把"参数格式错、被白名单拒绝"这整类漏掉了。

重算后（从已有 transcript）：

| 模型 | 调用总数 | 被拒/失败 | 成功率 | 旧 C4 | 新 C4 |
|---|---|---|---|---|---|
| Qwen | 40 | 3 | 92.5% | 1.000 | 0.962 |
| Gemma | 41 | 0 | **100%** | 1.000 | 1.000 |
| MiMo | 76 | **51** | **32.9%** | 1.000 | **0.574** |

C4 改为 `√(任务通过率 × 工具调用成功率)`。MiMo 编码能力轴因此从 55.4 → **40.1**，
编码排名从第 2 → **第 3**。**之前"靠效率轴压住 Gemma"的结论作废，那是评分缺陷造成的假象。**

## 六、阶段 G 加难版：32 文件级真实工程任务（2026-11-25 首次可跑）

此前 H1（多模块 Maven）因本地 `.m2` 缺依赖 + `mvn -o` 离线无法解析而跑不通。本次修复
（需联网跑一次 `mvn test` 补全 `_remote.repositories` 来源标记）后三题全部可跑：

| 任务 | 考什么 | Qwen | Gemma | **MiMo** |
|---|---|---|---|---|
| H1 多模块 Maven | 父 pom + 2 子模块 + JUnit，`mvn -o test` 通过 | ✅ 5轮7调 26.4s | ✅ 7轮7调 27.5s | ✅ 15轮16调 23.3s |
| H2 跨 13 文件重构 | cb→Promise 全链路改造 | ❌ db.js 漏 return | ❌ 漏改 review.js | ❌ db.js 漏 return |
| H3 Vue 组件构建 | computed/filter/sort/分页 + `vite build` | ✅ 11轮13调 54.2s | ✅ 8轮8调 55.7s | ❌ **npm 12 次被拒→无法构建** |
| **C5 通过率** | | **2/3** | **2/3** | **1/3** |

### 三个关键发现

1. **H2 三模型全败，但败因不同**：
   - Qwen / MiMo：`lib/db.js` 写成 `await new Promise(...)` 却**漏了 `return`**，导致 `query()` 返回 undefined
   - Gemma：8 个 domain 文件里**漏改 1 个**（`review.js` 仍是回调式）
   - 这是真实的、可复现的小模型弱点，不是验收器过严（验收器自测通过）

2. **MiMo 的 H3 失败是工具格式缺陷的直接后果**：
   它写的 `UserList.vue` 代码内容正确（1558 字符），但 `npm install` 连续 12 次被拒——
   因为它把 `"npm install"` 整串塞进 `command` 字段，而 schema 要求 `command:"npm"` + `args:["install"]`。
   **H1 能过是因为代码一次写对、不依赖自测；H3 必须真的跑构建，绕不过去。**

3. **C5 真实工程任务有区分度**：H1/H2/H3 三题，Qwen 2/3、Gemma 2/3、MiMo 1/3。
   加上 C4 修正后，MiMo 编码能力轴 40.1，明显落后 Qwen 61.5 与 Gemma 58.1。

## 七、解码速度口径修正（三模型统一重测）

原 BMS 的 decodeTps（Qwen 40.7 / Gemma 34.2）取自 LM Studio server-log 的 `eval time` 中位数，该值混入了：
- 长 prompt 的慢 decode
- 2–9 token 的极短输出（被首 token 延迟主导）

新增 `scripts/decode-speed.mjs` 统一重测（64K 档、流式 TTFT 分离、3×512tok 取中位）：

| 模型 | 新口径 | 旧日志值 |
|---|---|---|
| Qwen3.5-9B | 58.97 | 40.7 |
| Gemma4-12B | 50.86 | 34.2 |
| MiMo-V2.6-9B | 59.05 | — |

MiMo 解码速度与 Qwen 并列第一。64K/128K 预填充较慢是 prefill 计算差异（长上下文 attention 效率），不影响逐字生成速度。

## 八、结论

1. **MiMo-V2.6-9B 在 128K 档明显优于 Gemma**（153/136s PASS vs 189s FAIL），是当前 11GB 卡上能进 128K 的第二个模型。
2. **它的价值不在"更快"**——解码与 Qwen 持平，预填充反而更慢；价值在**128K 可用 + 同尺寸代码一次正确率**（7 个 Agent 任务代码全一次写对，无需自测）。
3. **它的风险在工具调用**：schema 参数格式系统性不合规（H3 因此直接失败），真实工作台接入需在 harness 层做参数容错（把 `command` 里空格分隔串拆回 `command+args`），否则浪费轮次甚至做不成任务。
4. **工具调用成功率是它最致命的问题**：32.9%（76 次里 51 次被拒），Gemma 是 100%。
   这直接把它在 BMS 五个场景里全部排到第 3。
5. **不建议用它替换 Qwen3.5-9B**：综合分低 8.9 分（49.5 vs 40.6），且工具兼容性是硬伤。
   **仅在"只做 128K 长文阅读、不需要调用工具"的场景下**才有优势。

原始记录：`results/64k-mimo.json`、`128k-mimo.json`、`128k-mimo-run2.json`、`acc-60k-mimo.json`、`agent-mimo.json`、`decode-mimo.json`、`preflight-mimo.json`、`hard-H1-mimo.json`、`hard-H2-mimo.json`、`hard-H3-mimo.json`
