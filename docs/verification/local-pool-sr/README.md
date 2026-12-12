# 本地图池参数验收

## Linux x64 离线复算

macOS ARM64 上通过 Docker 运行 Node 22.23.4（Debian Trixie，断网、只读挂载、临时目录可写）。使用 `@tosuapp/lazer-calculator-prebuilt@0.6.1-20260729-main.0`，按槽位应用 Mod 和 CL。精简镜像设置了 `DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1` 和 `DOTNET_SYSTEM_GLOBALIZATION_PREDEFINED_CULTURES_ONLY=0`。Windows 包不需要这些选项。

取 [S11 Group Stage 的公开图包和官方属性](https://oclr.org/api/v1/tournaments/s11/mappools)，按 MD5 从图包提取原始文件，用测试构造的 20250107 版数据库和独立 Songs 路径驱动服务端队列。19 张 MD5 和星数显示值全部一致。HD1 另测 NM 6.05167757，HD、HD 加 CL、HD 加 NF、SV2 和 CL 均为 6.38786216。

一次冷启动中，调用候选图池准备方法耗时 0.04 ms，首张 0.65 秒，整池 9.54 秒。导入同池耗时 0.67 ms，合计启动 19 次计算。每 15 ms 采样主进程和子进程 RSS 之和，峰值约 223 MiB，计算结束后残余子进程为 0。这里的耗时不含网站请求。

| 槽位 | BID | MD5 | Mod | 官方 SR | 本地 SR | 显示 |
| --- | ---: | --- | --- | ---: | ---: | ---: |
| NM1 | 4450755 | `abb7e6fa2b46f239b7aa1e80fdbdd7ca` | NM | 6.25619984 | 6.25619774 | 6.26 |
| NM2 | 4247751 | `8192d7638c30318df95a22c389d3d4be` | NM | 6.24061012 | 6.24061332 | 6.24 |
| NM3 | 3903745 | `6b766139eaf08d664918695dbacb5733` | NM | 6.03356981 | 6.03357498 | 6.03 |
| NM4 | 4919958 | `86d65b27578f6b9b75a908527cd8e65e` | NM | 5.91972017 | 5.91971810 | 5.92 |
| NM5 | 2650676 | `adfb82e058d8e91f320b6b6c737c17f6` | NM | 6.23975992 | 6.23975624 | 6.24 |
| NM6 | 5502665 | `02a9022ac5d13de7c9615eac0f2917d7` | NM | 5.96706009 | 5.96705763 | 5.97 |
| HD1 | 4603304 | `045529f5418a70386d7a99c763f00bae` | HD | 6.38785982 | 6.38786216 | 6.39 |
| HD2 | 5124088 | `25a61526d2480a690073ebf0b097e95a` | HD | 6.01443005 | 6.01443022 | 6.01 |
| HD3 | 3958947 | `32f85cd3e0ec09038d6ef1fb8837405d` | HD | 5.68818998 | 5.68818979 | 5.69 |
| HR1 | 4862106 | `3980ffe502d26592c8fe4be645744fd9` | HR | 6.18560982 | 6.18560885 | 6.19 |
| HR2 | 5606165 | `8cd4d7dcd7f96ef9ec6662e07f1805ed` | HR | 6.09668016 | 6.09668551 | 6.10 |
| HR3 | 5631666 | `14b862525ee686dd51c9872764ae828e` | HR | 5.68905020 | 5.68904614 | 5.69 |
| DT1 | 3243641 | `48a971a4d9a5f99c0e1217ee1f627cca` | DT | 6.45861006 | 6.45860994 | 6.46 |
| DT2 | 4402124 | `9244cbb61787932365e979bafde4af87` | DT | 6.34929991 | 6.34929672 | 6.35 |
| DT3 | 684339 | `2d520342ce3d4f00a751cae50a35baa7` | DT | 6.29589987 | 6.29589765 | 6.30 |
| DT4 | 5209779 | `9045e74b17943136c37a2db657bcc88d` | DT | 5.98907995 | 5.98908316 | 5.99 |
| FM1 | 3907939 | `86cf59126c2deac58bc61eab7e625276` | NM | 5.68665981 | 5.68665943 | 5.69 |
| FM2 | 3894799 | `e5548e4c1aceda01059349cd723a7d0b` | NM | 5.77255011 | 5.77254698 | 5.77 |
| TB1 | 5094852 | `9071d9c28f9813e97fbac4ba930ccee3` | NM | 6.43744993 | 6.43744552 | 6.44 |

## 数据库与画面

- 在 macOS 上读取 [Rewind 的 20210820 Stable 测试库](https://github.com/abstrakt8/rewind/tree/HEAD/testdata/osu%21)，解析出 15,153 个不同的有效 BID。按 [Stable 格式](https://github.com/ppy/osu/wiki/Legacy-database-file-structure#osudb) 跳过旧版与 20250107 起的星数表。新版分支由构造样本覆盖。
- MP5 录制确认 Stable v2 帧具有独立的游戏路径和 Songs 路径。Vue 组件测试使用 4603304 的 HD 值，覆盖图池、Pick、Ready、Prism、Playing、Ranking 与回池，检查管理器 NM 值不影响图卡。
- Windows CI 用随包 Node 从中文和空格路径执行离线合成谱面，比较 NM、HD、HR、DT 的数值和引擎。运行结果见对应 PR 的 Actions。
- Windows 直播机尚需用当前 Stable 数据库与完整图池，断外网联调 osu!tourney、tosu 和 OBS，核对 1920×1080 实际输出、重连与切场。
