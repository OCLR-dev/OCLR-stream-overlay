# 完整名单、实时房间观测与 Tier 验证

## 环境与结果

2026-12-01，macOS、Node.js v24.19.0、Chrome 158，1920×1080。使用隔离内存会话、合成 tosu 帧和替代头像；不读取赛事凭证、不连接真实房间或 OBS。

| 版本 / 工作分支 | 类型检查及构建 | 全量测试 | 浏览器合成检查 |
| --- | --- | --- | --- |
| 主版 `roster-presence-main`，目标 `main` | 通过 | 619/619 | 31/31 |
| 自定义版 `roster-presence-custom`，目标 `test/custom-match` | 通过 | 654/654 | 31/31 |

两版 `git diff --check` 通过。改动保留在各自工作分支，尚未提交、推送或创建 PR。

## 已验证行为

- Waiting、Roll、Mappool：每队 6、8、12、20 人全部渲染；名单不受实际捕获人数或 EX 减员影响；卡片均留在各自容器内。
- 当前房间仅观测到每队两名 UID 时，只高亮对应四名队员。空帧、过期和断开连接不会保留旧高亮或 Playing 身份；不将观测结果写回名单。
- Tier 来自真实录入或导入字段：队长红框，T1/T2/T3 金银铜，T4–T100 通用色。常规卡在姓名下方，紧凑卡在姓名左侧；未填 Tier 不推断档位。
- Playing：3v3/4v4 × 4:3/16:9 × 常规/EX 共八种组合。按固定 IPC 槽位显示身份，EX 保留蓝队原偏移；缺失槽显示默认剪影头像与“未知”，不高亮。替换 UID 后实际姓名更新，不继承原槽位 Tier。
- Playing→Ranking 的捕获 DOM 节点、位置和尺寸保持一致。身份条与谱面卡位于捕获区下方，两侧聊天框原位保留。
- Winner：每队 6、8、20 人，红队胜、蓝队胜和待确认三类分支；验证全名单、Tier 位置、容器边界及 live→stale 清除高亮。
- 控制台实际点击“已就绪”可提交独立 ready 命令，不改旧 arrival 字段；不再显示人工“已到场”操作。
- 单元测试另覆盖 Tier 别名与非法输入、导入名单有效来源、人工修改替换导入快照、IPC/side 冲突及同队 UID 匹配。

主版自动输出：[浏览器检查数据](browser-checks.json)。自定义版保留独立检查数据和截图，且验证独立会话、阶段名称与 BO 配置。

## 截图

- [常规六人名单与姓名下方 Tier](waiting-6.png)
- [八人名单](waiting-8.png)
- [二十人名单与逐人房间高亮](waiting-20.png)
- [Mappool 八人名单](mappool-8.png)
- [Mappool 二十人名单](mappool-20.png)
- [Playing 4:3 与未知槽位](playing-4x3.png)
- [Playing 16:9](playing-16x9.png)
- [Winner 二十人名单](winner-a-20.png)
- [Winner 待确认双队名单](winner-pending-20.png)

图池与谱面故意留空，不以合成赛事冒充真实资料；捕获区域没有真实 osu! 游戏内容。

## 复现

在对应工作分支构建后运行：

```sh
npm run build
npm test
node tools/verification/roster-presence.mjs
```

脚本通过原生 Chrome CDP 驱动浏览器。默认 Chrome 路径适配 macOS，可用 `CHROME_PATH` 指定安装路径。运行需要系统允许启动 Chrome 及其子进程，不通过关闭 Chrome sandbox 绕过权限。结束时关闭独立浏览器及服务，并校验临时配置目录后清理。

## 实机边界

本轮验证属于单元测试和合成浏览器回归，不等同于 Windows 上真实 osu!tourney、tosu 与 OBS 联调。正式播出前仍需在直播机确认真实 UID 出现/清空、换人、EX、Ranking 转场及 OBS 捕获内容对齐。
