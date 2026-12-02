# 环境报告（阶段 A）

测量时间：2026-11-22 06:40 (UTC+8)
测量方式：`nvidia-smi` / `Get-CimInstance` / LM Studio 原生 API `/api/v0/models` / GGUF 元数据直读
证据等级：**本机真实测量**（非估算、非社区数据）

---

## 1. 硬件

| 项 | 实测值 | 备注 |
|---|---|---|
| GPU | NVIDIA GeForce RTX 2080 Ti | `00000000:08:00.0`，WDDM 模式 |
| 显存 | 11264 MiB（11.0 GiB） | 空闲时占用 340 MiB（桌面合成） |
| Compute Capability | **7.5**（Turing / sm_75） | **无 bf16**、无 FlashAttention-2 原生、无 FP8 |
| 驱动 | 591.74 | CUDA Version 13.1 |
| CPU | Intel Core i7-9750H @ 2.60GHz | 6 核 12 线程（移动端） |
| 内存 | 31.8 GB 总量 / **8.0 GB 当前空闲** | 空闲值偏低，见 §5 风险 |
| 功耗上限 | 250 W，当前 11 W（P8 空闲） | 温度 28 °C |

### 磁盘

| 盘 | 空闲 | 总量 |
|---|---|---|
| C: | 15.6 GB | 200 GB |
| D: | 92.1 GB | 428 GB |
| E: | 42.7 GB | 426 GB |
| F: | 93.1 GB | 426 GB |
| M: | 203.8 GB | 1908 GB ← **模型库所在** |

模型库根：`M:/MyAI/huggingface/models`（LM Studio 已指向此处，非默认 `~/.lmstudio/models`）

---

## 2. 推理框架

| 框架 | 状态 |
|---|---|
| **LM Studio** | 运行中（`127.0.0.1:1234`），后端 `llama.cpp-win-x86_64-nvidia-cuda12-avx2` **2.80.1** |
| Ollama | 未安装 |
| vLLM | 未安装（且 sm_75 支持有限） |
| llama.cpp CLI | 通过 LM Studio 内置后端 |

LM Studio 后端配置原文：`C:\Users\Administrator\.lmstudio\.internal\backend-preferences-v2.json`
```json
{"formatDefaults":{"gguf":"llama.cpp-win-x86_64-nvidia-cuda12-avx2"},"versions":{"llama.cpp-win-x86_64-nvidia-cuda12-avx2":"2.80.1"}}
```

**Turing 限制（阶段 A 重点核查项）**：
- 无原生 bf16 → 只能用 f16/f32 或量化，KV 量化只能 q8_0/q4_0
- 无 FlashAttention-2 硬件加速路径，llama.cpp 的 `-fa` 在 sm_75 上是软件实现，**收益远小于 Ampere+**
- 不可照搬 RTX 40/50 的参数（如 FP8 KV、bf16 计算）

---

## 3. 已冻结候选：本机均已存在（零下载）

### 候选一：Qwen3.5-9B

| 项 | 值 |
|---|---|
| LM Studio id | `qwen/qwen3.5-9b` |
| 文件 | `M:/MyAI/huggingface/models/lmstudio-community/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf` |
| 大小 | 5,627,044,256 B = **5.24 GiB** |
| 量化 | Q4_K_M |
| arch | `qwen35` |
| 层数 | 32（全注意力层 **8**，`full_attention_interval=4`） |
| 训练上下文 | 262,144 |
| KV 形状 | 4 KV 头 × (256+256) = **32 KiB/token (f16)** |
| 能力 | `tool_use` |
| 附带 | `mmproj-Qwen3.5-9B-BF16.gguf`（921 MB，视觉投影）→ 是 VLM |

**同源其他版本（不重复下载，仅登记）**：MTP 版 5.87 GiB、DeepSeek-V4-Flash 蒸馏 Q4_K_S 5.35 GiB、Uncensored 5.63 GiB。

### 候选二：Gemma 4 12B QAT

| 项 | 值 |
|---|---|
| LM Studio id | `google/gemma-4-12b-qat` |
| 文件 | `M:/MyAI/huggingface/models/lmstudio-community/gemma-4-12B-it-QAT-GGUF/gemma-4-12B-it-QAT-Q4_0.gguf` |
| 大小 | 6,975,878,560 B = **6.50 GiB** |
| 量化 | **Q4_0（官方 QAT）** |
| arch | `gemma4` |
| 层数 | 48（全局层 **8** + 滑动窗口层 **40**） |
| 训练上下文 | 262,144 |
| KV 形状 | 逐层数组；全局层 1 头×512×2，滑动层 8 头×256×2，窗口 1024 |
| 能力 | `tool_use` |
| 附带 | `mmproj-gemma-4-12B-it-QAT-BF16.gguf`（175 MB）→ 是 VLM |

**非 QAT 对照版也在本机**：`google/gemma-4-12b` Q4_K_M 7.38 GiB —— 按任务书要求，**不与 QAT 结果混谈**。

---

## 4. 阶段 B 预判：显存账（算式，非实测）

用 `scripts/lib/kv-budget.mjs` 计算（本轮新增逐层 KV 头 + 滑动窗口支持）：

| 模型 | 权重 | KV f16 | KV q8 | 固定开销 | f16 上限 | q8 上限 |
|---|---|---|---|---|---|---|
| Qwen3.5-9B Q4_K_M | 5.24 GiB | 32 KiB/tok | 16 KiB/tok | 0 | **175,104** | 351,232 |
| Gemma 4 12B QAT Q4_0 | 6.50 GiB | 16 KiB/tok | 8 KiB/tok | 320 MiB | **248,832** | 518,144 |

公式：`maxCtx = (VRAM − weights − 400 MiB reserve − fixedBytes) / bytesPerToken`

**解读**：
- 两款在 **f16 KV 下都能装下 128K**（Qwen 175k、Gemma 248k），无需 KV 量化即达 128K 目标
- Gemma 4 权重更大，但因 40 层是滑动窗口（KV 封顶 320 MiB），**总 KV 反而比 Qwen 省一半**
- 64K 对两款都是低门槛：Qwen 需 2.0 GiB KV、Gemma 需 1.0 GiB + 320 MiB 固定

**但显存可行 ≠ 性能可行**：预填充速度由算力决定，与装不装得下无关。Turing 无 FA2，64K 预填充能否 <180s 必须实测（阶段 D）。

---

## 5. 风险与限制

1. **系统内存仅剩 8 GB 空闲**（总 31.8 GB）。若模型溢出到内存，会立刻触发严重交换——任务书 §六B 明令不得让电脑持续严重交换。**任何实测前先确认 RAM 空闲 ≥ 12 GB**，否则先关掉其他服务。
2. **sm_75 无 bf16**：任何以 bf16 为默认的推理配置需降级为 f16，速度与显存账都会变。
3. **LM Studio 有 40+ 个模型**，其中 `qwen3.5-9b-mtp`、`qwen3.6-35b-a3b-mtp` 等是 MTP 变体——任务书 §八.7 明确不默认测 MTP。
4. **模型 id 与文件名不一致**：LM Studio 允许任意 id，`qwen/qwen3.5-9b` 实际加载的是 `lmstudio-community` 版而非 `unsloth` 版。任务书 §九要求记录文件哈希，故以文件路径为准，不以 id 为准。
5. 模型库在 **M: 盘（可能是外置/虚拟盘）**。读取大文件时若盘掉线，会表现为加载超时而非报错。

---

## 6. 兼容性结论（阶段 A 收尾）

| 问题 | 结论 | 依据 |
|---|---|---|
| 推理框架支持 RTX 2080 Ti？ | **是**，llama.cpp CUDA12 后端，sm_75 在支持列表内 | 后端名 `nvidia-cuda12-avx2`，llama.cpp 长期支持 sm_75 |
| 两款候选架构受支持？ | **是**，LM Studio 已识别 `qwen35` / `gemma4` 且标 `tool_use` | `/api/v0/models` 返回 |
| 量化兼容？ | **是**，Q4_K_M / Q4_0 均为 llama.cpp 原生格式 | GGUF v3 |
| 权重是否已有？ | **是，两款全在** | 文件已定位并读元数据 |
| Chat Template 是否可用？ | 待阶段 C 验证（GGUF 内含 template） | — |

**部署可行性初判：两款都具备进入阶段 C 的条件，无需下载。**
