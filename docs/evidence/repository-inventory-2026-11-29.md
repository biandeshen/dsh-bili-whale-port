# 仓库盘点：小鱼相关口径与全工作区背景（2026-11-29）

## 小鱼相关仓库（正确口径）

按 2026-11-29 GitHub API、本地克隆与产品文档交叉核对，**我们名下与小鱼直接相关的仓库共 6 个**：当前主线 3 个，历史相关 3 个。

| 仓库 | 关系 | 当前状态 | 本地克隆 |
|---|---|---|---|
| `biandeshen/dsh-bili-whale-port` | 小鱼主产品 | 当前主线 | `E:/WorkSpace_Qoder/dsh-bili-whale` |
| `biandeshen/cognition-core` | 记忆/认知内核研究主线 | 当前研发 | `E:/workspace/cognition-core` |
| `biandeshen/local-llm-playbook` | 本地模型部署与评测支撑 | 当前支撑；直接引用小鱼 benchmark | `E:/WorkSpace_Qoder/local-llm-playbook` |
| `biandeshen/Cortico-local` | 早期私有小鱼宿主工作仓 | **已归档（2026-11-29）**；2026-11-21 后由独立上游克隆取代 | 无 |
| `biandeshen/Cortico` | Cortico 上游公开 fork | **已归档（2026-11-29）**；历史/上游镜像，不是当前 `host/cortico` 的来源 | 无 |
| `biandeshen/bili-cli` | 早期 B 站工具层 fork/实现参考 | **已归档（2026-11-29）**；当前产品不运行时依赖 | 无 |

第三方直接依赖不计入“我们的 6 个仓”：

- `Pal-AI-Lab/Cortico`：当前克隆在 `dsh-bili-whale/host/cortico`。
- `SAOS-3624/dsh-see-now`：视觉源码参考，8 个文件已 vendor 进小鱼。
- `Alterssss/dsh-bili-whale`：小鱼主产品上游。

`biandeshen/ai-project-workbench` 只是仓库名册/管理索引，不是小鱼产品、研发或运行依赖，**不计入这 6 个**。

### 这 6 个仓的删除判据

| 仓库 | 判断 | 依据 |
|---|---|---|
| `dsh-bili-whale-port` | 不可删 | 小鱼主产品 |
| `cognition-core` | 不可删 | 当前研发主线，本地还有未提交内容 |
| `local-llm-playbook` | 不可删 | 当前本地模型部署/评测支撑，仍被小鱼 benchmark 引用 |
| `Cortico-local` | **已归档，未删除** | 早期私有宿主；当前运行已改为 `host/cortico` 独立上游克隆。需要旧宿主回滚时可解除归档 |
| `Cortico` | **已归档，未删除** | 上游 fork；当前本地宿主 origin 是 `Pal-AI-Lab/Cortico`，不是这个 fork |
| `bili-cli` | **已归档，未删除** | 历史协议/上传参考；当前产品不运行时依赖它。需要旧上传实现参考时可解除归档 |

**三个旧仓已于 2026-11-29 归档；未删除任何仓库。**

## 口径与边界

- 下文全工作区扫描根：`E:/WorkSpace_Qoder`（下称 Q）与 `E:/workspace`（下称 W），仅作背景，不是小鱼仓库总数。
- 方法：只读枚举两层工作区内的 `.git`，核对分支、HEAD、`git status --porcelain` 与已配置 remote；未启动实例、未调用模型、未运行仓库测试、未删除或修改任何仓库。
- `dirty` 是工作树状态行数，包含未跟踪文件，不等于“有未提交代码”。
- “用户远端”只指本地 Git 配置中可确认的 `github.com/biandeshen/*`，不是对 GitHub 账号当前在线仓库数量的断言。

## 全工作区背景总数（非小鱼口径）

| 口径 | 数量 | 说明 |
|---|---:|---|
| 两个工作区的顶层 Git 仓库 | **26** | Q 8 个＋W 18 个 |
| 加上产品内 `host/cortico` 的常用工作口径 | **27** | 26 个顶层＋1 个宿主克隆 |
| 递归扫描全部 `.git` | **33** | 另有 6 个嵌套的第三方/vendor/临时测试克隆 |
| 本地配置指向用户 GitHub 的克隆 | **14** | 对应 **12 个不同远端**；AI-Creative-System-Map 与 ai-project-workbench 各有两份 |
| 小鱼产品树内的 `.git` | **2** | `Q/dsh-bili-whale` 与 `Q/dsh-bili-whale/host/cortico` |

## 33 个 Git 仓库全表

| # | 路径 | 分支 / HEAD | dirty | 已配置远端 | 删除判据 |
|---:|---|---|---:|---|---|
| 1 | `W/agent-ecologies` | `main` / `63287ca7f75d` | 0 | `israriqbal/agent-ecologies` | 第三方研究仓，保留 |
| 2 | `W/ai-game` | `master` / `a97254c461ba` | 1599 | 无 | 大量本地状态，保留 |
| 3 | `W/ai-project-workbench` | `main` / `c6c361cd2f3c` | 0 | `biandeshen/ai-project-workbench` | **不是可直删副本**，见下文对账 |
| 4 | `W/ai-town-portable` | `master` / `a8b5f6a8cd90` | 0 | `yurifox123/ai-town-portable` | 第三方研究仓，保留 |
| 5 | `W/airi` | `main` / `d396cbddd27f` | 7 | `biandeshen/airi` | 有本地修改，保留 |
| 6 | `W/BilibiliDown` | `master` / 无 HEAD | 19 | 无 | 有 19 个未跟踪/修改文件，不能按空仓删 |
| 7 | `W/cognition-core` | `feat/batch-07` / `4f5b478a90fa` | 1 | `biandeshen/cognition-core` | 独立研究项目且仍有未提交内容，保留 |
| 8 | `W/desktop-pet` | `master` / `36947418f278` | 74 | `biandeshen/desktop-pet` | 有本地修改，保留 |
| 9 | `W/docext` | `main` / `8a08bbd58fd2` | 0 | `NanoNets/docext` | 第三方依赖/研究仓，保留 |
| 10 | `W/hotkey-detective` | `1.2.0-alpha` / `616c4cb5eba1` | 0 | `gitcode.com/gh_mirrors/ho/hotkey-detective` | 第三方研究仓，保留 |
| 11 | `W/MinerU` | `master` / `4be86ee07aea` | 0 | `opendatalab/MinerU` | 第三方研究仓，保留 |
| 12 | `W/MYIDEA` | `main` / `4857bfc9e804` | 89 | `biandeshen/multi-agent-hub` | 有本地修改，保留 |
| 13 | `W/ofdrw` | `master` / `521ccf761cd5` | 1 | `toscode.gitee.com/ofdrw/ofdrw` | 有本地修改，保留 |
| 14 | `W/open-llm-vtuber-web` | `main` / `d176e7df2366` | 0 | `Open-LLM-VTuber/Open-LLM-VTuber-Web` | 第三方研究仓，保留 |
| 15 | `W/simple-httpserver` | `master` / `980933331367` | 8 | `biandeshen/simple-httpserver` | 有本地修改，保留 |
| 16 | `W/simple-spring` | `master` / `d9cd95b90446` | 75 | `biandeshen/simple-spring` | 有本地修改，保留 |
| 17 | `W/spawnground` | `main` / `ddb94b2986f4` | 0 | `josemingorance/spawnground` | 第三方研究仓，保留 |
| 18 | `W/weiboPicDownloader` | `master` / `25143a1ddaa4` | 9 | `yAnXImIN/weiboPicDownloader` | 有本地修改，保留 |
| 19 | `Q/AI-Creative-System-Map-2026` | `main` / `60f5df5c83dd` | 3 | `biandeshen/AI-Creative-System-Map-2026` | 有本地修改，且与 #31 不同 HEAD，保留 |
| 20 | `Q/ai-ecosystem-registry` | `main` / `194b6f314eb6` | 0 | `biandeshen/ai-ecosystem-registry` | 用户项目，保留 |
| 21 | `Q/ai-project-workbench` | `docs/harness-research-roadmap-20261126` / `85daffbbbd18` | 0 | `biandeshen/ai-project-workbench`（partial clone） | **不是 #3 的等价副本**，见下文对账 |
| 22 | `Q/dsh-bili-whale` | `port/core-opencode-panel` / `47318009b7aa` | 32 | `biandeshen/dsh-bili-whale-port`；上游 `Alterssss/dsh-bili-whale` | 小鱼主产品，保留 |
| 23 | `Q/dsh-see-now` | `main` / `a21b62d9fbda` | 0 | `SAOS-3624/dsh-see-now` | **有条件可删**：运行代码已 vendor，但会失去更新便利性 |
| 24 | `Q/genshin-miliastra-mcp` | `main` / `7091060417fe` | 2 | `8itlab/genshin-miliastra-mcp` | 有本地修改，保留 |
| 25 | `Q/local-llm-playbook` | `main` / `66b4b1a6aaca` | 0 | `biandeshen/local-llm-playbook` | 用户项目，保留 |
| 26 | `Q/my-codex-skills` | `main` / `c59a297cd9ee` | 0 | `biandeshen/my-codex-skills` | 用户技能库，保留 |
| 27 | `W/ai-game/tools/j2me-emu/freej2me-src` | `master` / `b1c4cf13e012` | 4 | `hex007/freej2me` | 嵌套第三方源码，有修改，保留 |
| 28 | `W/desktop-pet/Open-LLM-VTuber-backend` | `main` / `c15dbabf2ad6` | 0 | `Open-LLM-VTuber/Open-LLM-VTuber` | 嵌套第三方克隆，保留 |
| 29 | `W/desktop-pet/Open-LLM-VTuber-backend/frontend` | 无分支 / 无 HEAD | 0 | 无 | 空 Git 仓库，疑似误初始化；需确认后处理 |
| 30 | `W/desktop-pet/Open-LLM-VTuber-Web-v1.2.1` | detached / `dc0d9df95c2d` | 1 | `Open-LLM-VTuber/Open-LLM-VTuber-Web` | 嵌套第三方克隆，有修改，保留 |
| 31 | `W/MYIDEA/AI-Creative-System-Map-2026` | `main` / `82802550fd15` | 0 | `biandeshen/AI-Creative-System-Map-2026` | 与 #19 不同 HEAD，不能按重复副本删 |
| 32 | `Q/dsh-bili-whale/host/cortico` | `main` / `cba606f6aa9f` | 6 | `Pal-AI-Lab/Cortico` | 小鱼运行底座，保留；改动走补丁 |
| 33 | `Q/research/harness-smoke-20261126/preflight/codex-home/.tmp/plugins` | `main` / `82fd64bce386` | 99 | `openai/plugins` | 临时测试目录内的克隆，**清理候选**；确认无进程使用后可删 |

## 用户 GitHub 的 12 个不同远端

1. `biandeshen/AI-Creative-System-Map-2026`
2. `biandeshen/ai-ecosystem-registry`
3. `biandeshen/ai-project-workbench`
4. `biandeshen/airi`
5. `biandeshen/cognition-core`
6. `biandeshen/desktop-pet`
7. `biandeshen/dsh-bili-whale-port`
8. `biandeshen/local-llm-playbook`
9. `biandeshen/multi-agent-hub`
10. `biandeshen/my-codex-skills`
11. `biandeshen/simple-httpserver`
12. `biandeshen/simple-spring`

对应 14 份本地克隆：#3、#5、#7、#8、#12、#15、#16、#19、#20、#21、#22、#25、#26、#31。

## 两个“重复副本”的实际对账

### ai-project-workbench

- 两份都指向同一个用户远端，但本地历史不等价。
- `W/ai-project-workbench`：完整克隆，354 个可达提交，多个本地分支与完整 remote-tracking refs。
- `Q/ai-project-workbench`：partial clone（`[blob:none]`），只检出 `docs/harness-research-roadmap-20261126`，54 个可达提交，没有本地 `main`。
- 按当前本地对象比较：W 有 308 个提交不在 Q，Q 有 8 个提交不在 W。
- 结论：**不能把它判成“没用的重复目录”直接删**。若只要留一份，先决定哪份是主工作树，并把另一份的独有分支/提交推送、合并或归档。

### AI-Creative-System-Map-2026

- 两份指向同一远端，但 HEAD 分别是 `60f5df5c83dd` 与 `82802550fd15`。
- Q 副本还有 3 行未提交状态。
- 结论：同样不是字节/历史等价的重复副本，暂不删除。

## 小鱼“合并成一个仓库”到底完成没有

- **按产品目录口径：已经完成。** 外部 `Cortico`、`Cortico-up`、`Cortico-new` 当前均不存在；产品代码、能力包、转接头、脚本和文档都在 `Q/dsh-bili-whale`。
- **按字面“只有一个 `.git`”口径：没有完成，而且是主动改方案的结果。** `docs/evidence/single-repo-2026-11-20.md:3-6` 明确记录：2026-11-21 起废弃 subtree，改用 `host/cortico` 独立克隆，`host/` 不进主仓历史。
- 因此现在小鱼产品树有 2 个 `.git`：主产品仓＋第三方宿主克隆。这个差异是更新边界，不是外部宿主还没清掉。
- `host/cortico` 当前有 6 个补丁修改文件；第三方宿主源码仍应通过补丁更新，不直接魔改。

## 删除候选的最终判据

| 候选 | 判断 | 删除前必须满足 |
|---|---|---|
| `Q/dsh-see-now` | 有条件可删 | 已确认小鱼运行只读仓内 vendor；8 个文件与源仓 SHA-256 全匹配。若还要跟上游更新，建议保留或改用按需克隆 |
| `Q/research/.../.tmp/plugins` | 清理候选 | 确认没有测试/进程正在使用该临时目录 |
| `W/desktop-pet/.../frontend` | 疑似空仓 | 确认是误初始化且没有引用 |
| `W/ai-project-workbench` | **不可直删** | 先收敛独有分支/提交 |
| `W/cognition-core` | 不可判无用 | 仍是活跃研究项目，有未提交内容 |
| 任何 dirty>0 的仓库 | 不可直删 | 先检查未提交/未跟踪内容 |

**本轮没有删除任何仓库，也没有提交或推送。**
