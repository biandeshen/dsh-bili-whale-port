# 2026-11-23 · 按主人指令停机、禁自启、隔离 mimo

主人原话：「你把小鱼给我停了…别他妈乱启动，也别乱测试了…mimo 的这个供应商先禁用掉。
还有，为啥要开机自启动？给我停了」。执行时间 2026-11-23。

## 1. 停机

| 项 | 结果 |
|---|---|
| 7799 端口 | `curl` → 无响应（`000`），已停 |
| launcher / cortico 进程 | 0 个 |
| `day-watchdog --audit` 进程 | 0 个 |
| OFM 代理 / context watch | **仍在**（`proxy.mjs`、`watch.mjs`）——见下节说明 |

OFM 两个进程**没停**：它们是 `~/.dsh/ofm-go-proxy` 与 `~/.dsh/ofm-context`，
不属于小鱼（不调模型、不花 token），停它们会影响主人其它工具的代理。
若主人要一并停，见「附：怎么停 OFM」。

## 2. 开机自启

自启来源不是计划任务，是注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的两个值：

| 值名 | 内容 | 结果 |
|---|---|---|
| `WhaleCortico` | `E:\WorkSpace_Qoder\dsh-bili-whale\start-cortico.cmd` | **已删除** |
| `WhaleDayWatchdog` | `E:\WorkSpace_Qoder\dsh-bili-whale\start-day-watchdog.vbs` | **已删除** |

原值已备份到 `docs/evidence/autostart-removed-2026-11-23.json`，要恢复可以照抄回去。
复核：`(Get-ItemProperty 'HKCU:\...\Run').WhaleCortico` 与 `.WhaleDayWatchdog` 均为空。

## 3. mimo 供应商

| 动作 | 位置 | 可恢复方式 |
|---|---|---|
| 目录改名 | `~/.xiaoyu-home/providers/mimo` → `mimo.DISABLED-20261123` | `mv` 改回来 |
| `activeProvider` | `mimo` → `lmstudio`（本地 2080Ti） | 从 `config.json.bak-disable-mimo-20261123` 取回原值 |
| 停用说明 | `~/.xiaoyu-home/providers/mimo.DISABLED-20261123/WHY-DISABLED.md` | — |

## ⚠️ 还有一条直连 mimo 的路径没被这条挡住

`cap-media-studio` 的 TTS **不走 provider**：`packages/capabilities/cap-media-studio/src/vendor/tts.mjs:87`
直接 POST `https://api.xiaomimimo.com/v1/chat/completions`，
key 取自 `~/.local/share/mimocode/auth.json`（存在，2026-06-27）或环境变量 `MIMO_API_KEY`。

**没有擅自删那个 auth.json**——它可能是主人其它工具共用的。
要彻底停掉 TTS 的 mimo 调用，两条路（择一，需主人点头）：
1. 清掉/临时改名 `~/.local/share/mimocode/auth.json`（会影响任何共用这个 key 的工具）；
2. 关掉 media-studio 的语音合成（`media.tts` 相关开关）。

在此之前，只要有人点「合成语音」，仍会走到 MiMo。

## 附：怎么停 OFM（若要）

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'ofm-go-proxy|ofm-context' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```
它们也有自启：启动文件夹里的 `ofm-go-proxy.cmd` 与 `ofm-context-heal.vbs`
（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\`），**本轮没动**。
