# 名单来源优先级与实时玩家回退

## 行为

- 每队独立选择来源：非空 OCLR 注册快照 → 非空手工名单 → 新鲜 tosu 当前该侧选手。自定义版只使用本地名单，不接入网站授权。
- 保存名单保留全部成员、顺序、姓名与 Tier，不按 mode／EX／场上人数截断，不追加临时选手；仅姓名成员同样有效。
- 只有保存来源均为空时才回退到当前观测：按 IPC 顺序，同侧 UID 去重，未知侧或无效 UID 不展示，无 Tier 推断；不保存历史回退身份。
- 回退同时用于等待、Roll、图池和 Winner；过期、断线或空帧后消失。`hasRoster` 与实际来源同步，无来源时保留既有占位或无名单提示。
- Playing 的固定 IPC 捕获、身份槽位及谱面布局不改；128px 方形小队卡片样式不改。

## 验证

环境：2026-12-01，macOS，Node.js v24.19.0。浏览器使用本机 Chrome，1920×1080，独立内存会话、临时浏览器资料目录与合成玩家资料，不读取真实赛事凭证，不连接真实房间或 OBS。

```sh
npm run build
node --experimental-strip-types --test test/roster-display.test.ts test/roster-tiers.test.ts test/ui-state.test.ts test/victory-display.test.ts
node tools/verification/roster-presence.mjs --roster-source
node --check tools/verification/roster-presence.mjs
git diff --check
```

- 主版构建（含类型检查）、相关单测 25/25、脚本语法检查通过。
- 主版与自定义版合成浏览器检查均为 **77/77 通过**。`--roster-source` 保留此前 53 项名单、方形卡片、Tier、Playing／Ranking 捕获稳定性及就绪检查，新增 4 场景 × 6 项来源状态检查。
- 已核对无保存名单时的当前玩家回退、一队手工名单与另一队实时回退及自定义版回退画面。验证截图不入库，需要时可运行上面的 `--roster-source` 命令在本目录重新生成；机器可读结果保存在[浏览器检查结果](<browser-checks.json>)。
- 新增场景覆盖：OCLR／本地完整 20 人名单优先；没有保存名单时按侧、IPC、UID 去重回退；stale 清除回退；单侧仅姓名手工名单与另一侧回退并存；stale 保留保存名单；替换帧与空帧不沿用旧玩家。

结果仅代表合成浏览器与自动测试，未进行 Windows osu!tourney／tosu／OBS 实机联调。
