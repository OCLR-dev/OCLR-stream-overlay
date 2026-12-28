# 自定义赛事配置

Custom-Match 支持主办方自行录入 osu! 赛事资料。通用 Windows 包首次启动进入待配置的本地会话，升级时恢复该电脑保存的比赛。 [Windows 便携包](custom-match-windows.md)

## 启动与地址

```sh
npm run build
npm run custom
# 或：维护者需要隔离模拟信号时（两者不要同时启动）
npm run custom -- --simulate
```

控制台：http://127.0.0.1:3011/control 。只读输出：http://127.0.0.1:3011/overlay 。模拟器：http://127.0.0.1:24054/ ，仅在 `--simulate` 时存在。服务仅监听本机。若端口占用会拒绝启动，不抢占旧服务。工作区有独立运行租约，不与原工作区共用。

独立会话为 `.local/custom-match/session.json`，初始化前存入同目录 `archive/`；撤销与刷新恢复沿用原实现。损坏或非自定义会话拒绝覆盖。代码不加载 `.env.local`、OCLR Key 或赛事 API；本机 OCLR 代理返回 `OCLR_DISABLED_CUSTOM_MATCH`。

## 配置

在「比赛配置 → 本场资料」填写赛事标题、左右（红／蓝）播出队名、自由阶段名称、明确奇数 BO 与常规人数（`1v1` / `2v2` / `3v3` / `4v4`）。BO 支持 1–31，先赢目标为 `(BO + 1) / 2`；比分校验、菱形和系列结束同步。阶段名称不决定 BO。留空保持等待，无效值提示原因且保留上次有效值。已有局次时不能清空 BO，改小后不能低于现有比分。

同一区域可配置本场通用规则与播出视觉：每队 Ban 数量（`0`–`4`，默认 `2`）、是否禁止同队重复 Ban 同 Mod（HD/HR/DT，默认允许）、FM 中 EZ 倍率（`1`–`3`，默认 `1` 即关闭加成）、是否启用 EX 规则（默认关闭，`1v1` 不可启用）、赛事 Logo 显示方式（文字标题 / 自定义图片上传 / 隐藏，自动同步到顶栏、转场与 Showcase）、主题强调色（`match.accentColor`，提供 6 组内置预设与任意 HEX 取色，默认 `#d9483b`，自动同步到播出画布与导播控制台并做双端对比度保护），以及右下角弹幕槽位开关（`match.showStreamChat`，自定义赛事默认关闭以释放宽幅谱面卡，开启后按固定 `420×142` 留白兼容 OBS `blive.chat` 合成）与 Winner 逐图战报开关（`match.showVictoryRecap`，默认关闭，开启后在 Winner / Draw 展示 `SERIES SCORECARD`）。

完整名单每队最多 20 人，每行填写 `用户名,UID,Tier`。也可只填名字或 UID。第三列可留空，队长可填 `C`、`Cap`、`Captain`、`队长` 或 `0`，其他档位可填 `1` 到 `100`、`T2` 或 `Tier2` 等写法。例如：

```text
Alice,12345,C
Bob,67890,T2
Carol
```

等待、Roll、图池与 Winner 优先使用该队的本地名单。名单中的 UID 用于高亮房间里的队员；仅填姓名的队员仍会显示。某队未填名单时，画面临时显示 tosu 当前观测到的该侧选手，断线或数据过期后清除。在「开场 / Roll」勾选「已就绪」可单独确认该队就绪。Playing 使用固定槽位捕获游戏画面，底栏中央显示完整高度的谱面卡。

Winner 同时展示已记录的逐图赛果。阶段明确写为 `Grand Final`、`GF` 或「总决赛」时显示 `CHAMPION`。队伍横幅、开场等待、过场卡、赢图提示与 Winner 优先显示自定义队伍旗帜（支持 PNG / JPEG / WebP / 安全 SVG，最大 2 MiB），未配置时自动回退为队名首字标识。图池仍为每行 `标签 谱面ID 标题`，标题可省略；除常规 `NM`/`HD`/`HR`/`DT`/`FM`/`CA`/`TB` 外，还支持 `EZ`、`HT`、`FL`、`SV`、`LN`、`ACC`、`4K`/`7K` 等自定义 Mod 槽位。已引用条目不能删除。封面取匹配的 tosu 背景或 osu! 官方封面。匹配图池时，准备、Playing 和 Ranking 共用服务端按槽位计算的谱面参数（`NM`/`HD`/`HR`/`DT`/`EZ`/`HT`/`FL` 按对应 Mod 计算，其余自定义槽位以 `NM` 为基准）。未给出其他赛事 FM 裁判规则时不显示 OCLR 的 FM 限制文案。

## 外部比赛 JSON 导入导出与队旗接口

可在「比赛配置 → 本场资料 → 导入 / 导出比赛 JSON」选择 `.json` 文件、粘贴 JSON 或导出当前配置，也可直接通过本机 HTTP 接口与外部脚本、表格工具或赛事后台对接（仅监听 `127.0.0.1`，拒绝跨站浏览器请求）：

| 接口 | 用途 |
| --- | --- |
| `GET /api/custom-match/config` | 导出当前单场配置为 `custom-match-config-v1` JSON（默认内联 Logo 与队旗 Data URI；加 `?includeAssets=0` 仅导出文本配置，加 `?download=1` 触发下载） |
| `POST /api/custom-match/import` | 智能导入单场（`custom-match-config-v1`）或整届赛事资料包（`custom-tournament-bundle-v1`），最大 24 MiB |
| `GET / DELETE /api/custom-match/bundle` | 读取、导出（`?download=1`）、下载示例模板（`?template=1`）或清除本机保存的整届赛事资料包 |
| `POST /api/custom-match/bundle/apply` | 从本机已缓存的整届赛事资料包一键切场（选 `matchId` 或自由组合 `leftTeamId` / `rightTeamId` / `poolId`，支持 `reset: true` 存档切新场，切场时队旗走本机缓存零外网依赖） |
| `POST /api/custom-match/bundle/pool` | 直接向已加载资料包追加一套新图池或按 `id` 更新已有图池（支持每行 `标签 谱面ID 标题` 文本，保留已有全部队伍与队旗缓存） |
| `GET / POST / DELETE /api/custom-flag/a` 与 `/api/custom-flag/b` | 单独读取、上传或清除左右队伍旗帜（PNG / JPEG / WebP / 安全 SVG，最大 2 MiB，与 `/api/custom-logo` 规则一致） |

### 整届赛事资料包（`custom-tournament-bundle-v1`，推荐表格办赛使用）

适合 Google Sheets / 腾讯文档办赛：赛前一次导入全部队伍（含队旗与名单）、首批图池和赛程表，导播在控制台「赛事资料包选场」直接下拉选场次或自由配对切场（支持「交换红蓝」与「存档并切换为新场」），也可在控制台点「下载赛事包模板」获取标准样例：

- **分轮次增量更新（不丢队旗）**：后续每轮新图池和赛程公布时，无需重新导出整份含图文件：
  1. 在控制台「赛事资料包选场」点「`+ 新增 / 更新图池`」直接粘贴新图池文本保存；或
  2. 推送带 `"merge": true`（或勾选控制台「资料包导入时增量合并」）的轻量纯文本 JSON（只写新增 `pools` 和 `matches`，`teamA`/`teamB` 可直接引用已有队名）；或
  3. 点「导出纯文本」（`?download=1&includeAssets=0`）编辑后重新导入——只要省略 `flag` / `logo` 字段，本机已缓存的所有队旗与赛事 Logo 均自动保留（仅显式传 `null` 或 `""` 时清除）。

- `tournament`：赛事标题、Logo、主题色、默认人数、Ban 数、FM EZ 倍率、BP 规则/预设等通用配置。
- `teams[]`：队伍库（`id` 可省、`name`、`flag`、`roster`）；导入时将队旗统一缓存到本机会话目录的 `custom-bundle/`，若个别队伍公开外链失效会记录提示并回退首字标识，不阻断整包导入。
- `pools[]`：各轮图池（`id` 可省、`name`、可选 `stageName`/`bestOf` 与 `entries`/`maps`，支持 `EZ1`/`HT1`/`FL1`/`SV1`/`4K1` 等自定义 Mod 槽位）。
- `matches[]`：赛程列表（可选；`teamA`/`teamB` 支持填队伍 ID 或直接填队名，`poolId` 支持填图池 ID 或图池名，未排赛程也可直接自由配对）。

### 单场配置（`custom-match-config-v1`，兼容便携包启动模板与后台推送）

```json
{
  "format": "custom-match-config-v1",
  "title": "示例赛事 2026",
  "stageName": "Grand Final",
  "bestOf": 11,
  "mode": "4v4",
  "source": "4x3",
  "banCount": 2,
  "allowSameModBan": true,
  "fmEzMultiplier": 1,
  "exEnabled": false,
  "logoMode": "image",
  "logo": "data:image/png;base64,... 或 https://example.com/logo.png",
  "accentColor": "#d9483b",
  "showStreamChat": false,
  "showVictoryRecap": false,
  "teams": {
    "a": {
      "id": "team-red",
      "name": "Red Team",
      "flag": "data:image/png;base64,... 或 https://example.com/red.png",
      "roster": [
        { "name": "Alice", "osuId": 12345, "tier": "C" },
        { "name": "Bob", "osuId": 67890, "tier": 2 }
      ]
    },
    "b": {
      "id": "team-blue",
      "name": "Blue Team",
      "flag": "https://example.com/blue.png",
      "roster": ["Carol,24680,T1"]
    }
  },
  "pool": [
    { "label": "NM1", "beatmapId": 123456, "title": "Song Title" },
    { "label": "TB1", "beatmapId": 654321 }
  ],
  "bpPreset": "single-ban-alternate"
}
```

- `logo` 与 `teams.a.flag` / `teams.b.flag` 支持 Data URI（单文件自包含）或公开 `http(s)` 图片链接（导入时自动下载并缓存到本机会话目录，拒绝本机/内网地址与不安全 SVG）；省略表示保留现有图片，传 `null` 或 `""` 表示清除。
- `pool` 支持对象数组（省略 `id` 或 `mod` 时自动按 `label` 补全）或每行 `标签 谱面ID 标题` 文本；`roster` 支持对象数组或每行 `用户名,UID,Tier` 文本。
- 导入默认原地更新并保留已有比分、BP 和赛果，支持一键「撤销上一步」；若当前已有比赛记录且需要切换新场，可勾选「导入前先存档并初始化新场」或传入 `reset: true`（先存档再重置，保留 tosu 连接地址与自动跟随开关）。
- 兼容可选字段 `ldcS2`：在未启用 LDC S2 计分模块的版本导入时会保留其余配置并返回提示警告。

在「比赛配置 → 游戏数据」填写实际 WebSocket 地址。Windows 新会话默认使用启动器检测到的本机 tosu；切换到手填地址后即按该地址连接，旧会话沿用已保存的选择。收到有效赛事数据后，左右队名跟随 tosu，已保存的名单保留。红队读取房间左侧，蓝队读取右侧。空地址或断线时等待，自动化意图保留。地址修改会重新连接，不需重启；换源后重新建立观测基线。Playing 实时队分、Ranking 总分、当前谱面和聊天共用现有链路；缺少图池或本局记录不阻止实时显示，未观察到有效开打的 Ranking 不补计胜。

## LDC S2 V3.1 计分

在比赛配置中导入公示 HTML 或参数 JSON，确认 UID 绑定并选择轮次。服务观察到开局后锁定本图计分模式、轮次和参数。中途修改从下一局生效。每队需要 T1 至 T4 各一名且四人贡献齐全，缺员时保留个人分，队分和分差待核对。

窗口小字保留 stable 含 Mod 的原生分，大字为 LDC 贡献分。按 ScoreV2 计分倍率计算：NF / NM 按 1，HD 按 1.06，HR 按 1.10，DT / NC 按 1.20，组合 Mod 按乘积计算（如 HDHR 按 1.166、HDDT 按 1.272）。FM / TB 按各选手实际 Mod 分别计算。先将原生分除以对应倍率并精确四舍五入（有 `play.unmoddedScore` 时直接使用），应用个人曲线、封顶并取整，再乘回 Mod 倍率并四舍五入。默认预估模式不自动判胜；可在 LDC 面板勾选「允许按 LDC 估算自动判胜」，在阵容齐全且分差不低于 1,000 分时自动记胜，低于 1,000 分的贴身局仍拦下交由人工核对。

需修正估算或 Mod 未支持时，在 Ranking 的个人贡献明细中填写裁判确认的去 Mod 原分（保留转盘奖励），点「补录裁判原分」。录错可点「撤销补录」。核对两边贡献后手动记胜，战报会保存补录标记和原分。补录只对本局该 UID 的当前成绩有效，成绩变化、断线或重赛后需重新核对。未支持的 Mod 不猜测倍率，补录按原有曲线计算。公示预估与补录均不自动判胜。

## OBS 节目画面与录像打点

- 连接 OBS 后，回到控制台查看「OBS 节目画面」。这里约每两秒更新节目场景名和缩略图，并显示推流与录制状态。工作室模式下以 Program 为准。休息或广告结束后，在缩略图旁点「切回当前比赛布局」。
- OBS 未连接时显示「Overlay 预览」。已连接但显示「暂时读不到画面」时，在 OBS 的 Program 监看。
- 在 OBS 开始录制。tosu 观察到房间从准备进入 Playing 时，直播服务自动标记开打或同图重赛。开局有人没加载时，使用 osu!tourney Panic 重新观战会保留原开打时间。同图结算后再次开打，或导播点击「重赛本图」后实际开打，才会新增重赛打点。全场结果确认时也会自动打点，包括表演赛平局。中途接入从下一次观察到的事件开始。关闭控制台网页期间，直播服务继续打点。
- 录制中点击「标记精彩时刻」。停录后展开「录像打点」，点击「复制时间轴」，用时间码在对应录像中定位。暂停录制期间跳过打点，重新开始录制会另起一组。「重新接入」表示服务在录制中恢复了 OBS 连接。
- 每场打点保存在会话数据目录的 `recording-timelines` 子目录。刷新或重启后，继续同一场即可查看。备份时把该目录与录像一起保留。

Windows OBS 两套比赛预设共用 Client 0 应用音频。在「比赛配置 → OBS」查看窗口绑定，在 OBS 混音器核对电平。

## BP 格式

采用「双方各一次 Ban → 自动交替 Pick（无二轮 Ban）」的赛事可直接选择这个 BP 预设，再在图池操作队伍的 Ban／Pick。首次两项 Ban 完成后单独选择先 Pick 方，后续自动交替。没有有效 tosu 信号时，可在「图池 BP」选动作后点击谱面。已有两项首 Ban 可以直接采用此流程，不清空记录。

自定义规则从 Pick 开始时，若房间已经选好首图，确认先 Pick 后会在准备状态稳定时自动应用。

其他规则可展开「自定义 BP 顺序」，通过选项逐条添加 Ban / Pick、上下调整顺序与选择结尾自动交替，也可展开「查看 / 粘贴原始文本规则」按每行 `动作 队伍` 粘贴，修改后自动生效。无默认顺序；资料缺失时等待，不套用固定顺序。

| 动作 | 含义 |
| --- | --- |
| `ban` | 真实 Ban 完成后立刻进入下一动作；Ban 槽按该队出现次序分配 |
| `pick` | 真实 Pick 后准备本图，等待有效开打与结束，才进入下一动作 |
| `alternate` | 只能放最后一行；从所写队伍开始按需交替 Pick，不用手工列完整场 |

队伍可以是 `red`／`blue`，也可以是 `ban-first`／`other-ban`、`pick-first`／`other-pick`。引用两类先手时，仍分别在 Roll 选择“先 Ban”和“先 Pick”，可为同一队。完整固定顺序可只写 ban / pick；用尽后明确等待，不自行补顺序。规则最多 40 行。

以下示例先完成双方两轮 Ban，再交替 Pick。

```text
ban ban-first
ban other-ban
ban ban-first
ban other-ban
alternate pick-first
```

服务端根据规则生成当前与后续动作，胜方不改变轮换。开始 BP 后，在「图池 BP」直接修正动作。要修改文字规则，先撤销到 BP 开始前。

每队支持 0–4 个 Ban 槽（默认 2 个），默认允许同队重复 Ban 同一类 Mod，可在「本场资料」按需开启 HD/HR/DT 不重复限制。BO 大于 1 时，双方都达到先胜目标减一才进入决胜比分，停止自动分配普通 Pick。BO1 可以正常选择普通图。TB 不可 Ban（开启 EX 时亦禁 EX）。准备期换图、热身、重赛、改分和换场见[现场操作手册](main-operator-contract.md)。

## 开发与验证

开发可使用 `npm run watch -- --simulate`。隔离端口必须同时指定独立会话：`npm run watch -- --simulate --app-port 3012 --ws-port 24055 --session-file /path/to/test-session.json`。

排查过早计胜时，关注 Ranking 已开始但客户端仍在发送上一帧分数的情况，核对后续分数变化和自动撤回。历史测试见[自定义版验收](verification/custom-match/README.md)、[MP5 验收](verification/mp5-live-fixes/README.md)和[主线同步记录](verification/main-custom-sync/README.md)。

## Showcase 回放清单

1. 先启动普通 osu!stable，并在「游戏数据」连接相应的 tosu。回放使用系统默认的 osu!stable 安装路径，也可在当前桌面控制台的「设置」选择普通 `osu!.exe`。请预先安装谱面。
2. 从控制台顶部进入「Showcase · 图池演示」，录入或复制演示图池，将本地 `.osr` 拖到对应行，或点「选文件」。补入的本地回放会随清单保留。
3. 在 Showcase 的 OBS 设置中创建场景并启用自动过场。将普通 osu! 游戏采集放在背景源与过场来源之间，将 Showcase 切到 OBS Program。看到「遮挡已确认」后点「播放下一张」。缺件可现场补入，或点其他已就绪行的「设为下一张」。已播的谱面可用「重播本张」再次播放。

#### 提前添加无 BID 谱面

1. 在普通 osu!Stable 安装谱面，先配置好基础图池。只有本地谱面时可以从空清单开始。
2. 在「演示现场」点「＋ 添加本地谱面」，填未占用的 Slot，选择插入位置、对应难度的 `.osu`（最大 2 MiB）和 `.osr`（最大 8 MiB）。文件版本不一致时，按提示重新选择。
3. 开播前点「检查本地文件」。若提示未找到谱面，在普通客户端按 F5 刷新，确认 tosu 连接后再检查。看到「本地 · 已就绪」后，按正常顺序点「播放下一张」。播出参数和背景跟随本机 tosu。
4. 清单与回放副本保存在本机 Showcase 数据目录的 `showcase.json` 和 `showcase-local`，退出服务后保留。可在对应行换回放或移除本地谱面，原始文件不受影响。更换整套图池前请保留原件。
