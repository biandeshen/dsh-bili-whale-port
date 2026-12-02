# 证据索引（EVIDENCE-INDEX）

后续 AI 接手时按本表定位原始证据。**不复制大日志全文**，只给路径与提取方法。

---

## 一、本轮基准原始数据（最高可信度：脚本自动产出）

目录：`local-llm-benchmark/results/`

| 文件 | 内容 | 生成脚本 |
|---|---|---|
| `preflight-qwen.json` | Qwen 兼容性预检 4 项 + thinking 探测 | `scripts/preflight.mjs` |
| `preflight-gemma.json` | Gemma 兼容性预检 4 项 + thinking 探测 | `scripts/preflight.mjs` |
| `preflight-mimo.json` | MiMo 兼容性预检 4 项 + thinking 探测 | `scripts/preflight.mjs` |
| `64k-qwen.json` | Qwen 64K 资格赛（60,074 tok / 36.5 s） | `scripts/qualify-64k.mjs` |
| `64k-gemma.json` | Gemma 64K 资格赛（61,219 tok / 64.0 s） | `scripts/qualify-64k.mjs` |
| `64k-mimo.json` | MiMo 64K 资格赛（60,124 tok / 39.6 s） | `scripts/qualify-64k.mjs` |
| `128k-qwen.json` | Qwen 128K（121,470 tok / 98.6 s） | `scripts/qualify-64k.mjs` |
| `128k-gemma.json` | Gemma 128K（124,107 tok / 188.9 s） | `scripts/qualify-64k.mjs` |
| `128k-gemma-run2.json` | Gemma 128K 复测（逐位相同） | `scripts/qualify-64k.mjs` |
| `128k-mimo.json` | MiMo 128K（121,579 tok / 153.3 s） | `scripts/qualify-64k.mjs` |
| `128k-mimo-run2.json` | MiMo 128K 复测（稳定性核对） | `scripts/qualify-64k.mjs` |
| `acc-60k-qwen.json` | Qwen 60K 准确性 8 题（含每题答案/耗时） | `scripts/accuracy.mjs` |
| `acc-60k-gemma.json` | Gemma 60K 准确性 8 题 | `scripts/accuracy.mjs` |
| `acc-60k-mimo.json` | MiMo 60K 准确性 8 题（唯一错题 count-facts 系口径歧义） | `scripts/accuracy.mjs` |
| `agent-qwen.json` | Qwen Agent 7 任务（含完整 transcript） | `scripts/agent-task.mjs` |
| `agent-gemma.json` | Gemma Agent 7 任务（含完整 transcript） | `scripts/agent-task.mjs` |
| `agent-mimo.json` | MiMo Agent 7 任务（含 51 次工具参数格式错误记录） | `scripts/agent-task.mjs` |
| `decode-qwen.json` | Qwen 解码速度干净口径（58.97 tok/s） | `scripts/decode-speed.mjs` |
| `decode-gemma.json` | Gemma 解码速度干净口径（50.86 tok/s） | `scripts/decode-speed.mjs` |
| `decode-mimo.json` | MiMo 解码速度干净口径（59.05 tok/s） | `scripts/decode-speed.mjs` |
| `raw-results.json` | 上面所有结果的汇总（机器可读） | `scripts/make-matrix.mjs` 相关 |
| `benchmark-results.csv` | 两款候选的扁平对比 | 内联脚本 |

## 二、历史服务端日志（独立证据源）

目录：`C:\Users\Administrator\.lmstudio\server-logs\2026-11\`

| 文件 | 日期 | 大小 | 内容 |
|---|---|---|---|
| `2026-11-15.1.log` | 11-15 | 418 KB | Qwen 首次大上下文实验（ctx 32K→128K 切换） |
| `2026-11-16.1.log` | 11-16 | 9.9 KB | 少量请求 |
| `2026-11-17.1.log` | 11-17 | 4.3 MB | Qwen 长会话 + prompt cache 淘汰 |
| `2026-11-21.1~6.log` | 11-21 | 10 MB×5 | **DeepSeek-V4-Flash 蒸馏版上下文档位实验**（含 192K 溢出证据） |
| `2026-11-22.1.log` | 11-22 | 8.9 MB | **本轮全部测试**（Qwen/Gemma 64K/128K/准确率/Agent） |

**提取方法**（可复现）：
```bash
node local-llm-benchmark/scripts/extract-logs.mjs --since 2026-11-01 --out local-llm-benchmark/logs/extracted.json
```
输出：`local-llm-benchmark/logs/extracted.json`（按模型 × ctx 分组的 prefill/decode 统计）

**关键日志原文定位**：

| 证据 | 文件:行 | 原文 |
|---|---|---|
| 128K Qwen 冷预填充 | `2026-11-22.1.log` 附近 07:08 | `prompt eval time = 97973.76 ms / 121470 tokens (1239.82 tokens per second)` |
| 192K 溢出 | `2026-11-21.5.log` | `prompt eval time = ... / 32457 tokens (36.56 tokens per second)` |
| 全 GPU 卸载 | `2026-11-15.1.log` | `n_gpu_layers already set by user to 999999` |
| ctx 配置 | `2026-11-15.1.log` | `n_slots = 1, n_ctx_slot = 65536` |

**复现命令**：
```bash
grep -n "121470" ~/.lmstudio/server-logs/2026-11/2026-11-22.1.log
grep -n "36.56 tokens per second" ~/.lmstudio/server-logs/2026-11/2026-11-21.5.log
```

## 三、测试脚本（可复用）

目录：`local-llm-benchmark/scripts/`

| 脚本 | 作用 | 依赖 |
|---|---|---|
| `preflight.mjs` | 8K/16K 兼容性预检（中文/JSON/工具/克制/思考） | LM Studio API |
| `qualify-64k.mjs` | 64K/128K 资格赛（冷加载+冷前缀+自动标定） | LM Studio API + `lms` CLI |
| `accuracy.mjs` | 长上下文准确性 8 题（机器判分） | LM Studio API |
| `agent-task.mjs` | Agent 7 任务闭环（真执行+自动验收） | LM Studio API + node/javac |
| `extract-logs.mjs` | 从 server-logs 提取真实指标 | 只读 |
| `make-matrix.mjs` | 生成 `LOCAL-LLM-MATRIX.csv` | 读 results/*.json |

**支撑库**（在仓库主目录）：
- `scripts/lib/kv-budget.mjs` — GGUF 元数据 → KV 上界（支持混合架构 + 滑动窗口）
- `scripts/bench-local-context.mjs` — 上下文档位实测（产出 §3.3 的 192K 溢出数据）
- `tests/kv-budget.test.mjs` — 16 个用例

## 四、阶段报告（人读版）

目录：`local-llm-benchmark/results/`

| 文件 | 内容 |
|---|---|
| `stage-c-preflight.md` | 兼容性 + 三个框架坑 |
| `stage-d-64k-qualification.md` | 64K 资格赛 |
| `stage-e-accuracy.md` | 长上下文准确性 + 缓存污染说明 |
| `stage-f-128k.md` | 128K + Gemma 超时归因 |
| `stage-g-agent.md` | Agent 7 任务 + 区分度不足的诚实结论 |
| `rankings.md` | 加权评分与置信度分析 |

## 五、环境与模型身份

| 文件 | 内容 |
|---|---|
| `local-llm-benchmark/environment.md` | 硬件/框架/模型清单 |
| `local-llm-benchmark/models/manifest.json` | 模型 sha256 + 框架版本 + KV 配置 |
| `local-llm-benchmark/PLAN.md` | 阶段与判据 + 成本控制 + 已知偏差 |

## 六、外部资料（非本机实测，需区分）

| 来源 | 内容 | 性质 |
|---|---|---|
| `biandeshen/ai-project-workbench` PR #73 | 22/24/32/48/64/96/128GB 硬件分档、27B/35B-A3B GGUF 体积 | **纸面研究，非实测** |
| `https://huggingface.co/bartowski/Qwen_Qwen3.5-35B-A3B-GGUF` | 35B-A3B Q4_K_M = 22.29 GB | 外部文件体积 |
| `https://ai.google.dev/gemma/docs/core` | Gemma 4 官方内存估算 6.7 GB | 官方估算 |
| `https://github.com/BAEM1N/llm-bench` | 第三方跨平台 Qwen3.5 跑分 | 外部实测（不同硬件） |

**这些数字不得与本机实测混写。**

## 七、配置（本机，不在仓内）

| 路径 | 内容 |
|---|---|
| `C:\Users\Administrator\.lmstudio\.internal\backend-preferences-v2.json` | 后端版本 |
| `C:\Users\Administrator\.lmstudio\.internal\user-concrete-model-default-config\...\<model>.gguf.json` | per-model 加载配置（ctx/KV/FA） |
| `M:/MyAI/huggingface/models/` | 模型库根（非默认 `~/.lmstudio/models`） |

## 八、缺失的证据（诚实清单）

| 缺什么 | 为什么重要 | 怎么补 |
|---|---|---|
| GPU 功率/温度曲线 | 笔记本+TB3 散热是否可持续 | `nvidia-smi --query-gpu=power.draw,temperature.gpu --loop` 配合长任务 |
| RAM 峰值曲线 | 判断是否触发交换 | 性能监视器或 `typeperf` |
| 24h 连续运行 | "AI 员工"定位核心 | 跑一个真实任务循环，记录失败 |
| 多模块 Maven 测试 | Java 主战场 | 建父子 pom 工程 |
| 真实 Vue 构建 | 前端主战场 | 建 vite 工程 |
| 并发吞吐 | 多 Agent 场景 | `--parallel 4` + 并发请求 |
| 22GB 魔改卡 | 升级决策前置 | 需硬件到位 |
| 每次运行的截图 | 可视化证据 | 测试时截图存 `logs/screenshots/` |
