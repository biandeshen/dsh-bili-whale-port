# 部署建议（DEPLOYMENT-RECOMMENDATIONS）

基于本机实测（2026-11-22）。所有数字可回溯到 `results/*.json`。

## 一、结论先行

| 用途 | 推荐 | 上下文 | 理由 |
|---|---|---|---|
| **日常主力** | **Qwen3.5-9B Q4_K_M** | **64K** | 预填充快 1.75×、省 920 MiB、64K 准确率 100% |
| 需要 128K 时 | Qwen3.5-9B Q4_K_M | 128K（按需） | 98.6 s 达标，但显存余量仅 594 MiB |
| 备选 / 长文件定位弱项可换 | Gemma 4 12B QAT Q4_0 | 64K | 官方 QAT、稳定性好，但慢且 128K 不达标 |

**默认建议**：Qwen 64K。Gemma 作为第二选择保留在机器上（已下载，不占额外磁盘）。

## 二、推荐启动配置（已实测验证）

### LM Studio CLI

```bash
lms load "qwen/qwen3.5-9b" -c 65536 --parallel 1 --gpu max -y
```

**逐项理由**：

| 参数 | 值 | 为什么 |
|---|---|---|
| `-c 65536` | 64K | 实测 36.5 s 预填充；128K 虽可用但显存余量只 594 MiB |
| `--parallel 1` | 单路 | 默认 4 路会把 64K 切成每路 16K。你同一时刻只有一个回合 |
| `--gpu max` | 全卸载 | 实测 +6,811 MiB 全在显存，速度 1,648 tok/s；溢出会掉到 43 tok/s |

### per-model 加载配置（LM Studio 界面里设，不在仓内）

路径：`C:\Users\Administrator\.lmstudio\.internal\user-concrete-model-default-config\...\<model>.gguf.json`

```json
{
  "llm.load.contextLength": 65536,
  "llm.load.numParallelSessions": 1,
  "llm.load.llama.flashAttention": true,
  "llm.load.llama.kCacheQuantizationType": {"checked": true, "value": "q8_0"},
  "llm.load.llama.vCacheQuantizationType": {"checked": true, "value": "q8_0"},
  "llm.load.llama.acceleration.offloadRatio": 1,
  "llm.load.llama.tryMmap": true
}
```

**KV q8_0 的实测收益**（2026-11-21 在 2080 Ti 上量过）：

| 配置 | 128K 预填充 | 256K 预填充 | 生成 |
|---|---|---|---|
| f16 KV | 17.8 s | 902 s（溢出） | 30–34 tok/s |
| **q8 KV + FA** | 18.0 s | **24.9 s** | **41.7 tok/s** |

**关键**：q8 KV 让 256K 从"不可用"变成"可用"，128K 生成还快了 22%。
但 256K 生成会掉到 7.4 tok/s（每步反量化），**128K 是甜点**。

⚠ 注意：Turing 架构（sm_75）**没有原生 FA2**，`flashAttention: true` 在 llama.cpp 里是软件路径，
收益远小于 Ampere+。但实测仍有效（256K 从 902 s → 24.9 s），所以保留。

## 三、接入 OpenAI-compatible API 的三个坑（实测）

### 坑 1：`response_format` 只认 `json_schema` / `text`

```bash
# ❌ 被拒
{"response_format": {"type": "json_object"}}
# → {"error":"'response_format.type' must be 'json_schema' or 'text'"}

# ✅ 正确
{"response_format": {"type": "json_schema", "json_schema": {"name": "x", "strict": true, "schema": {...}}}}
```

**影响**：如果你要接自己的工作台，结构化输出必须给完整 schema，不能只写 `json_object`。

### 坑 2：Gemma 4 默认开思考，会吃光输出预算

```bash
# ❌ 默认：80 max_tokens 里 77 个被 reasoning 吃掉
{"model": "google/gemma-4-12b-qat", "messages": [...]}

# ✅ 关闭（唯一有效方式）
{"model": "google/gemma-4-12b-qat", "reasoning_effort": "none", ...}

# ❌ 无效（实测仍输出 <|channel>thought）
{"chat_template_kwargs": {"enable_thinking": false}}
```

Qwen3.5-9B 默认不思考，无需设置。

### 坑 3：`args` 必须是数组（若接自定义宿主）

LM Studio 自身不涉及，但若接入需要转发 `tool_calls` 的宿主，注意工具参数是 JSON 字符串，
解析失败会导致工具调用变成空对象。本仓 `webui-helpers.ts:80` 的 `call()` 已处理。

## 四、128K 的正确用法

**不要默认开**。理由：

1. 显存余量 594 MiB（10,670 / 11,264）——Windows 桌面合成 + 浏览器一开就可能挤爆
2. 一旦溢出，速度**断崖式**掉到 43 tok/s（不是慢慢变慢）
3. 64K 已覆盖绝大多数场景：一个中等 Java 模块 + 测试约 20–40K

**什么时候开**：
- 需要读整个大型项目（如 30+ 文件的 Spring Boot 工程）
- 且**关闭所有其他 GPU 应用**（浏览器硬件加速、视频、游戏）
- 且接受 98.6 s 的首次预填充

**命令**：
```bash
lms unload --all
lms load "qwen/qwen3.5-9b" -c 131072 --parallel 1 --gpu max -y
```

## 五、长期运行的成本

| 指标 | 数值 | 说明 |
|---|---|---|
| 常驻显存 | 8.4 GiB（64K） | 剩下约 2.8 GiB 给桌面 |
| 单次 64K 预填充 | 36.5 s | 之后同前缀走缓存，约 1 s |
| 生成速度 | 30–42 tok/s | 取决于是 f16 还是 q8 KV |
| 单任务平均耗时 | 16.6 s | 7 个 Agent 任务平均 |
| 每小时任务数 | ≈217 | 3600 / 16.6 |

**"AI 员工"定位的实际含义**：
- 可以做：代码修改、测试编写、文档整理、仓库级问答
- 不适合做：需要 200K+ 上下文的全仓库分析、需要极高准确率的一次性关键决策
- 内存约束：系统 RAM 只剩 8–10 GB 空闲，**不要同时跑第二个大模型**

## 六、什么工作交给本地、什么交给云端

| 工作 | 本地（Qwen 64K） | 云端强模型 |
|---|---|---|
| 单文件改 bug、写测试 | ✅ 实测通过 | 不必 |
| 跨 3–5 文件重构 | ✅ 实测通过 | 不必 |
| 读 60K 代码库回答问题 | ✅ 实测 100% | 不必 |
| 多模块 Maven 工程改造 | ⚠ 未测 | 建议 |
| 全仓库架构分析（>128K） | ❌ 装不下 | 建议 |
| 需要一次做对的关键改动 | ⚠ 7/7 但不保证 | 建议双检 |
| 长期后台无人值守 | ✅ 但注意显存 | 不必 |

## 七、如果显卡升级（任务书 §十一 第 13 问）

| 升级到 | 重新值得评估的 |
|---|---|
| 16 GB | Gemma 4 128K（当前超时，但显存不是瓶颈，**算力才是**——升级显存救不了速度）；Qwen 35B-A3B MoE 可能装下 |
| 24 GB | Qwen3.5-35B-A3B（MoE，A3B 激活 3B，可能又快又强） |
| 32 GB | 上述全部 + 更大 MoE |
| 48 GB | 可考虑非量化或高精度大模型 |

**重要**：Gemma 128K 超时是**算力问题不是显存问题**（显存 10,650 < 11,264，未溢出）。
单纯加显存不会让它变快。要提速需要 Ampere+ 的 FA2 硬件路径。

## 八、回滚

两款模型都在 `M:/MyAI/huggingface/models`，不需要重新下载。
若 Qwen 出问题，一条命令切到 Gemma：

```bash
lms unload --all
lms load "google/gemma-4-12b-qat" -c 65536 --parallel 1 --gpu max -y
```

（注意：Gemma 需要 `reasoning_effort: "none"`，否则思考会吃光输出。）
