# Playing 和 Ranking 谱面卡的 Pick 队色

在 1920×1080 的 `/overlay` 构建页回放 `test/score-flow-v3.test.js` 的模拟会话。先确认红队先 Ban、蓝队先 Pick，手动补红队 HD1 和蓝队 HR1 两个 Ban。房间依次换到 NM1 和 NM2，每次在准备状态保持两帧、相隔 500ms，再进入 Playing、Ranking 和大厅。

检查图池条目的 `data-team`、底栏 `.map-row` 的 `data-pick` 和槽位。NM1 应为蓝队，NM2 应为红队。在 Playing 和 Ranking 下检查 `.map-row::before` 的边框及 `.current-map::before` 的背景。

| 浏览器 | 修复前 | 修复后 |
| --- | --- | --- |
| Chromium 109.0.5412.0 | 图池有队色，底栏的 Pick 和槽位正确，但边框为 0px，彩条背景为 none | 2px 边框与图池队色相同，顶部彩条可见 |
| Chrome 158.0.8127.88 | 2px 混色边框和顶部彩条 | 保持原样 |

两个浏览器额外核对了 TB、热身和无 Pick 时的中性边框。蓝队 Pick 时开启红队 EX，边框仍为蓝色。测试使用本地模拟快照，未连接现场 OBS。

## Chromium 109 对比

![红队 Pick 修复前](before.png)
![红队 Pick 修复后](after.png)
![蓝队 Pick 修复后](blue.png)
