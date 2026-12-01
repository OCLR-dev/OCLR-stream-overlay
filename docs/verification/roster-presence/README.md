# 自定义版名单与房间观测

2026-12-01，在 macOS 和 Node.js v26.12.0 上验证。测试使用独立的内存比赛和合成 tosu 数据，Chrome 以 1920×1080 打开比赛输出与控制台。

| 场景 | 核对内容 |
| --- | --- |
| 等待、Roll、图池、Winner | 本地名单最多 20 人，仅填姓名的成员也可显示。未设名单的一侧显示当前房间选手。空帧、断线与数据过期后清除实时身份。 |
| Roll、图池 | 左右队人数可不同，1–4 人显示方形卡片，5 人起显示横条。见 [3 人对 8 人](roll-mixed-3-8.png)。 |
| Playing、Ranking | 3v3 和 4v4 的常规及 EX 布局覆盖 4:3 与 16:9。换人后 Tier 跟随同队 UID，进入结算时保留捕获节点和坐标。见 [Playing 身份条](playing-4x3.png)。 |
| 控制台 | 点击「已就绪」后保存对应队伍的确认状态。 |

77 项浏览器检查通过，运行时异常为 0。[检查结果](browser-checks.json)

复现时从仓库根目录运行以下命令。脚本会打印新建的临时目录，报告与截图保存在该目录。可用 `CHROME_PATH` 指定 Chrome 可执行文件。

```sh
npm run build
npm test
node tools/verification/roster-presence.mjs --roster-source
```

本次验证未连接 Windows 上的 osu!tourney、tosu 或 OBS。
