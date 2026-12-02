# local-llm-benchmark

本机（RTX 2080 Ti 11GB / sm_75 / i7-9750H / 32GB RAM）本地大模型选型实测。

执行日期：2026-11-22。框架：LM Studio 2.80.1（llama.cpp CUDA12）。

## 结论

**Qwen3.5-9B Q4_K_M 64K** 为本机主力推荐（加权 10.00 / 10）。
Gemma 4 12B QAT Q4_0 为备选（9.47），64K 可用、128K 不达标。

详见 [FINAL-REPORT.md](FINAL-REPORT.md)。

## 目录

```
environment.md                阶段 A：硬件/框架/模型清单
PLAN.md                       阶段划分与判据
models/manifest.json          模型身份（sha256 + 框架 + KV 配置）
research/                     候选证据、量化证据、排除理由
results/                      每阶段原始 JSON + 阶段报告
  stage-c-preflight.md
  stage-d-64k-qualification.md
  stage-e-accuracy.md
  stage-f-128k.md
  stage-g-agent.md
  rankings.md
  raw-results.json
  benchmark-results.csv
benchmarks/                   测试工程（agent workspace 等）
scripts/                      全部可复现脚本
DEPLOYMENT-RECOMMENDATIONS.md 部署配置与接入方式
SKILL-LEARNING-NOTES.md       可复用规则与失败经验
FINAL-REPORT.md               14 个必答问题
```

## 复现

### 0. 前置检查

```bash
nvidia-smi --query-gpu=name,memory.total,compute_cap --format=csv
curl -s http://127.0.0.1:1234/api/v0/models | head -c 500
powershell -NoProfile -Command "(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB"
```

**RAM 空闲必须 ≥ 6 GB**，否则会触发交换。

### 1. 显存账（不动模型）

```bash
cd <repo-root>
node --input-type=module -e "
import fs from 'node:fs'
import { readGgufFacts, kvBytesPerToken, maxContextFor, ggufMetaBufferBytes } from './scripts/lib/kv-budget.mjs'
const p='<gguf 路径>'
const n=ggufMetaBufferBytes(p,fs); const b=Buffer.alloc(n)
const fd=fs.openSync(p,'r'); const k=fs.readSync(fd,b,0,n,0); fs.closeSync(fd)
const m=readGgufFacts(b.subarray(0,k)); const kv=kvBytesPerToken(m,2)
console.log(maxContextFor({vramBytes:11264*1024**2, weightsBytes:fs.statSync(p).size, bytesPerToken:kv.bytesPerToken, fixedBytes:kv.fixedBytes||0}))
"
```

### 2. 兼容性预检（8K/16K）

```bash
node local-llm-benchmark/scripts/preflight.mjs \
  --model "qwen/qwen3.5-9b" --ctx 16384 \
  --out local-llm-benchmark/results/preflight-qwen.json
```

### 3. 64K 资格赛

```bash
node local-llm-benchmark/scripts/qualify-64k.mjs \
  --model "qwen/qwen3.5-9b" --target 60000 --ctx 65536 \
  --out local-llm-benchmark/results/64k-qwen.json
```

### 4. 长上下文准确性

```bash
node local-llm-benchmark/scripts/accuracy.mjs \
  --model "qwen/qwen3.5-9b" --tokens 60000 --ctx 65536 \
  --out local-llm-benchmark/results/acc-60k-qwen.json
```

### 5. 128K

```bash
node local-llm-benchmark/scripts/qualify-64k.mjs \
  --model "qwen/qwen3.5-9b" --target 120000 --ctx 131072 \
  --out local-llm-benchmark/results/128k-qwen.json
```

### 6. Agent 闭环

```bash
node local-llm-benchmark/scripts/agent-task.mjs \
  --model "qwen/qwen3.5-9b" \
  --out local-llm-benchmark/results/agent-qwen.json
```

## 已知环境约束

| 约束 | 影响 | 处理 |
|---|---|---|
| sm_75 无 bf16、无原生 FA2 | 不能照搬 Ampere+ 参数 | 用 f16 权重 + q8 KV |
| Windows `javac` 默认 GBK | 中文源码编译报错 | `-encoding UTF-8` |
| 仓库根是 ESM | Agent 测试 workspace 的 `require` 失效 | workspace 内写 `type:commonjs` |
| LM Studio 不支持 `json_object` | 结构化输出写法不同 | 用 `json_schema` |
| Gemma 4 默认开思考 | 输出预算被 reasoning 吃掉 | `reasoning_effort: "none"` |
| 系统 RAM 仅 8–10 GB 空闲 | 不能同时跑两个大模型 | 逐款加载 |

## 证据等级约定

本仓所有数字标注来源：

- **本机真实测量**：`results/*.json` 里有原始记录
- **理论估算**：`kv-budget.mjs` 算出的上界
- **未验证**：报告中明确标"未测"

不把估算当实测，不把单次当统计结论。
