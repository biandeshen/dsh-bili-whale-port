# AGENT-EVALUATION

真实工具调用闭环评测。**不是问"你会不会调工具"，是真的执行并自动验收。**

## 一、评测方式

```
模型输出 tool_calls
  → 脚本真的读写文件 / 跑 node / 跑 javac+java
  → 结果回灌给模型
  → 模型继续，直到调用 finish 或轮次耗尽
  → 自动验收器（spawnSync）判对错
```

### 工具集（5 个，全部真实执行）

| 工具 | 作用 | 沙箱约束 |
|---|---|---|
| `list_files` | 递归列目录 | 限 workspace 内 |
| `read_file` | 读文件 | 限 workspace 内，截断 30KB |
| `write_file` | 写文件 | 限 workspace 内，自动建父目录 |
| `run_command` | 执行命令 | **白名单**：node/npm/python/java/javac/mvn/echo/ls/cat/grep |
| `finish` | 声明完成 | — |

路径越界直接抛错。命令不在白名单直接拒绝。

## 二、七个任务

| # | 任务 | 考的维度 | 验收方式 |
|---|---|---|---|
| 1 | fix-bug | 读代码+读测试+定位+改+验证 | `node calc.test.js` 输出 ALL TESTS PASSED |
| 2 | create-api | 读规格+从零实现+自跑+自修 | `node verify.js` 输出 ALL PASSED |
| 3 | restraint | **不该调工具时不调** | 无工具调用 + 答案正确 |
| 4 | error-recovery | 工具报错后自纠 | 读回 data.json 的 age===4 |
| 5 | java-service | **Java** 实现+编译+运行 | `javac -encoding UTF-8` + `java` 输出 ALL PASSED |
| 6 | multi-bug | **600 行长文件**里找 4 个 bug | `node bugs.js` 输出 ALL PASSED |
| 7 | cross-file-refactor | **跨 3 文件**统一改名 | `node check.js` 输出 ALL PASSED |

## 三、结果

| # | 任务 | Qwen3.5-9B | Gemma 4 QAT |
|---|---|---|---|
| 1 | fix-bug | ✅ 5轮/7调/26.7s | ✅ 7轮/7调/12.2s |
| 2 | create-api | ✅ 5轮/7调/12.9s | ✅ 8轮/8调/32.1s |
| 3 | restraint | ✅ 1轮/0调 | ✅ 1轮/0调 |
| 4 | error-recovery | ✅ 4轮/4调/4.3s | ✅ 5轮/5调/5.4s |
| 5 | java-service | ✅ 8轮/8调/25.1s | ✅ 6轮/6调/23.0s |
| 6 | multi-bug | ✅ 4轮/4调/33.1s | ✅ 6轮/6调/47.2s |
| 7 | cross-file-refactor | ✅ 7轮/10调/13.1s | ✅ 9轮/9调/14.0s |
| | **合计** | **7/7** | **7/7** |

## 四、汇总指标（任务书 §七要求项）

| 指标 | Qwen | Gemma |
|---|---|---|
| 任务成功率 | 100% | 100% |
| 总工具调用 | 40 | 41 |
| **不必要工具调用** | **0** | **0** |
| 总轮次 | 34 | 42 |
| 平均轮次/任务 | 4.9 | 6.0 |
| 总端到端耗时 | 116.0 s | 135.3 s |
| 平均单任务耗时 | 16.6 s | 19.3 s |
| **每小时成功任务数** | **≈217** | **≈186** |
| 输入 token | 53,946 | 46,680 |
| 输出 token | 6,746 | 4,970 |

## 五、诚实结论：这组任务没有区分度

**两款都是 7/7。** 这是必须直说的：

1. **任务太简单**：都是单文件/小规模级别，9B/12B 都够用
2. **样本量不足**：7 题 × 1 次，只是初步结论
3. **未重复验证**：任务书 §六H 要求"重要结果重复验证"，本轮未做

**因此结论是"两款都达到可用门槛"，不是"Qwen 更好"。**

## 六、能记录的三个真实差异

### 1. Qwen 更省轮次（4.9 vs 6.0）

看 transcript：Qwen 倾向"读一次→想清楚→一次写完"；
Gemma 倾向"读→写→再读验证→再改"。Gemma 更保守，按轮计费时 Qwen 更省。

### 2. 单任务耗时互有胜负

| 任务 | 谁更快 |
|---|---|
| fix-bug | Gemma（12.2 vs 26.7） |
| create-api | Qwen（12.9 vs 32.1） |
| java-service | Gemma（23.0 vs 25.1） |
| multi-bug | Qwen（33.1 vs 47.2） |

**没有一边倒**。这与阶段 D/F 的"Qwen 预填充快 1.75×"不矛盾——
Agent 单轮上下文小（<8K），主要耗时在生成与工具往返。

### 3. 长文件定位：Qwen 4 轮，Gemma 6 轮

与阶段 E 的 `count-facts` 结果一致（Gemma 在聚合/精确定位上略弱）。
**但只有 1 个样本，不能外推。**

## 七、环境坑（不是模型问题）

| 坑 | 现象 | 修法 |
|---|---|---|
| ESM 污染 | workspace 继承仓库 `"type":"module"`，`require` 不可用 | 每次重置写 `type:commonjs` |
| javac GBK | Windows javac 默认 GBK，中文源码报错 | `-encoding UTF-8` |
| 脚本 bug | 请求失败分支缺 `content` 字段 | 补默认值 |

**这三个坑第一次都表现为"模型 FAIL"，排查后确认是环境问题。**
这是 `SKILL-LEARNING-NOTES.md` R10 的来源。

## 八、若要真正区分，需要加难

1. 多模块 Maven 工程（父子 pom、DI、`mvn test`）
2. 真实 Vue 组件（路由、状态、`npm run build`）
3. 跨 10+ 文件架构重构（改名 + 接口迁移 + 全量测试）
4. 每题重复 3 次取中位数

## 九、原始数据

`results/agent-qwen.json`、`results/agent-gemma.json`（含完整 transcript）
