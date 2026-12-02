# 运行日志（自动生成）

生成时间：2026-11-21T23:43:09.000Z

- 阶段 C 预检 Qwen：summary=COMPATIBLE
- 阶段 C 预检 Gemma：summary=COMPATIBLE
- 阶段 D 64K Qwen：verdict=PASS · prefill=36.5s · vram=8566MiB
- 阶段 D 64K Gemma：verdict=PASS · prefill=64.0s · vram=9486MiB
- 阶段 E 60K Qwen：acc=100% · pass=8/8
- 阶段 E 60K Gemma：acc=87.5% · pass=7/8
- 阶段 F 128K Qwen：verdict=PASS · prefill=98.6s · vram=10676MiB
- 阶段 F 128K Gemma：verdict=FAIL · prefill=188.9s · vram=10650MiB
- 阶段 F 128K Gemma 复测：verdict=FAIL · prefill=188.9s · vram=10650MiB
- 阶段 G Agent Qwen：pass=7/7
- 阶段 G Agent Gemma：pass=7/7

注：本日志由 results/*.json 自动汇总，不手工填写。
