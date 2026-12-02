# 阶段 C：小规模兼容性检查（8K/16K 预检，不计入正式资格）

测量时间：2026-11-22 07:00–07:20
条件：LM Studio 2.80.1 / llama.cpp CUDA12 后端 / `--parallel 1 --gpu max` / ctx=16384 / temperature=0
证据等级：**本机真实测量**

## 结果总表

| 检查项 | Qwen3.5-9B Q4_K_M | Gemma 4 12B QAT Q4_0 |
|---|---|---|
| 加载成功 | ✅ 11.5–12.6 s | ✅ 11.8–28.7 s |
| 显存增量 | +6,811 MiB | +8,433 MiB |
| GPU 卸载生效 | ✅ | ✅ |
| ① 中文 | ✅「鲸鱼用肺呼吸。」 | ✅「鲸鱼用肺呼吸。」 |
| ② 结构化输出 | ✅ 严格 JSON | ✅ 严格 JSON |
| ③ 工具调用 | ✅ `read_file{path}` | ✅ `read_file{path}` |
| ④ 不该调时不调 | ✅ `tool_calls=[]`，答「2」 | ✅ `tool_calls=[]`，答「2」 |
| 结论 | **COMPATIBLE 4/4** | **COMPATIBLE 4/4** |

原始记录：`results/preflight-qwen.json`、`results/preflight-gemma.json`

## 三条框架级发现（不是模型能力差异，但会影响下游测试可比性）

### C-1. `response_format.type=json_object` 被 LM Studio 直接拒绝

```
{"error":"'response_format.type' must be 'json_schema' or 'text'"}
```

LM Studio 2.80.1 的 `/v1/chat/completions` 只认 `json_schema` / `text`。
**影响**：接入工作台时必须用 `json_schema`（带完整 schema），不能照抄 OpenAI 的 `json_object` 写法。
**证据**：两款模型均返回同一错误，属框架层，非模型层。

### C-2. Gemma 4 默认开启 thinking 通道，且会吃光输出预算

默认请求下 `content` 里混入未剥离的思考标记：

```
<|channel>thought*   Input: "1+1等于几？只回答数字" …
<channel|>2
```

`usage.completion_tokens_details.reasoning_tokens = 77`（max_tokens=80 → 只剩 3 token 给答案）。

**三种开关实测**：

| 开关 | 效果 |
|---|---|
| 默认 | 思考开，77 reasoning tokens |
| `reasoning_effort: "none"` | ✅ **思考关，0 reasoning tokens** |
| `chat_template_kwargs.enable_thinking: false` | ❌ 无效，仍输出 `<|channel>thought` |

**影响**：
- 所有下游测试（64K 资格赛、长上下文、编程）必须固定 `reasoning_effort`，否则速度与质量不可比
- 思考模式在长上下文任务上可能反而更好，所以**两种模式都要测**，但必须分开记录
- 接入工作台时，Gemma 4 需要显式传 `reasoning_effort`

### C-3. Qwen3.5-9B 不产生思考 token（默认即关闭）

同参数下 `reasoning_tokens` 不存在。两款模型的思考行为**天生不同**，不能默认"同参数即公平"。

## 显存实测 vs 预算估算

| 模型 | 预算估(KV+权重+reserve) | 实测 16K 增量 | 差异 |
|---|---|---|---|
| Qwen3.5-9B | 5.24 GiB 权重 + 0.5 GiB KV = 5.74 GiB | 6,811 MiB = 6.65 GiB | +0.9 GiB（CUDA context + 计算缓冲） |
| Gemma 4 QAT | 6.50 GiB 权重 + 0.25 GiB KV + 0.31 固定 = 7.06 GiB | 8,433 MiB = 8.24 GiB | +1.2 GiB |

**结论**：`reserveBytes=400 MiB` 对 16K 是偏紧的（实际约 900 MiB–1.2 GiB）。
64K 档预算需按 +1.2 GiB 修正，否则可能把"刚好溢出"判成"装得下"。

## 是否进入阶段 D

两款均 **COMPATIBLE**，且显存足够跑 64K。进入阶段 D（64K / 180s 资格赛）。

**前置确认**：RAM 空闲 ≥ 12 GB，否则先清理。全 GPU 卸载下权重走 mmap，不占 RAM 副本，但 CUDA context 与 KV 仍需主机侧少量内存。
