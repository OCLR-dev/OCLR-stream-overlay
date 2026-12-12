# OCLR 直播项目

**如果某句话的作用只是防止被质疑，而不是推进论证，请删除。**

## 修改前

- 用 `git status -sb` 和 `git worktree list` 核对工作树、分支和已有改动。只修改和提交本次任务涉及的内容，保留无关改动。独立问题另行说明。
- 按任务查阅本分支的 [README](README.md)、[播出设计](DESIGN.md)和[现场操作](docs/main-operator-contract.md)。用实现和测试核对当前行为，历史验收用于追溯。
- 沿调用链找到负责该状态的模块，复用现有校验和错误处理。新增校验、回退或兼容分支要能指出对应的需求、失败路径或调用方。

## 比赛状态与自动化

- `src/` 适配数据源。`server/session/` 维护 [Schema v3](docs/design/score-flow-architecture-refactor.md)。`model.js` 处理状态变更，`automation.js` 判断房间事件，`scoring.js` 和 `ex-scoring.js` 为画面与战报统一计算队分。
- 系列比分、Ban/Pick 和逐图战报分别保存。直接改分保留战报。覆盖、删除或重赛时只退回原记录实际计入的分数和 EX 次数。旧 Ranking 帧不能覆盖人工纠错。
- 自动 BP、切画面和计胜独立，默认开启，热身时暂停。断线保留设置，重连后重新观察。中途接入可直接播实时数据，缺失的历史留空。
- 自动计胜要求连续观测开打和稳定结算，并通过赛制与谱面校验。漏标 Pick 不影响计胜。每局最多自动计一次，可单局跳过。同一 Ranking 中有效成绩再变时，撤回本次自动战报及对应加分和 EX 扣减，提示核对，允许继续下一图。
- 初始化先存档，可撤销，可保留房间和跟随设置。改存档结构时一并验证撤销历史和暂停状态的迁移。

## 导播与播出

- 面向社区志愿直播员。提示写清现场情况和下一步，诊断细节放在维护入口。重赛和争议赛果由裁判决定，Winner 由导播展示。
- `ui/` 的 `/control` 操作共享会话。切工作区标签不切播出，切画面不改比分。`server/obs/` 管理 OBS 场景、捕获和录像打点。手动切到休息或广告后由导播返场。
- OBS 只读订阅 `/overlay`。场景常驻，Playing 和 Ranking 共用稳定槽位及透明捕获区。除过场外保持游戏无遮挡，Stream Chat 留给 OBS 合成。
- `/showcase` 独立管理图池与回放，`/showcase?clean=1` 只读播出。演示操作保留本场 BP、比分和画面。

## 数据与运行环境

- 主版只读网站赛事资料，比赛操作只写本机会话。区分缺失、过期和零值。布局验证可用完整 MP5 或注明赛季的完整历史图池，当前赛季缺项留空。
- API Key 仅由本机服务端读取。[直播授权](docs/streaming-api.md)允许浏览器在登录握手或手动连接时短暂转交令牌，交接后仅由 Node 在内存中持有。真实凭证不得进入 URL、日志、测试样本或仓库。
- `npm run sim` 只模拟 tosu，重置信号保留本场。合成赛事用 `npm run sim -- --offline-oclr`。
- Vite 根目录限于 `ui/`，生产服务只公开构建页面和允许的静态资源。`tools/windows-launcher/` 的 Wails 外壳管理进程、设置和更新，内嵌页面与浏览器共用 Node 服务。更新时保留用户目录和便携模式下的资料。

## 验证

- 首次安装用 `npm ci`，保留锁文件和工具链主版本。构建和测试用 `npm run build && npm test`。按需选测，计分用 `test/score-flow-v3.test.js`，OBS 用 `test/obs.test.js`，网站接入用 `test/streaming.test.js`。
- 视觉改动优先复用现有组件和 CSS 变量，实际渲染受影响的画面。改动转场时检查首次加载、连续切换、中途反向和低帧率下的表现。
- 改捕获布局时在 1920×1080 核对受影响的人数、比例、常规与 EX 布局，对比 Playing 和 Ranking 位置。区分模拟、采样回放和 Windows 上 osu!tourney、tosu、OBS 的实机结果。
- 启动器前端用 `npm run build:launcher`，Go 测试和打包验证见 [Windows CI](.github/workflows/windows-portable.yml)。

## 分支与交付

- 共用改动默认从 `main` 和 `test/custom-match` 各建工作分支，分别验证、提 PR 并报告结果。同步前对照两版差异，保留各自的数据接入、配置和会话逻辑。专属改动只进对应版本。用户指定范围时按指定范围交付。
- 合并后确认目标分支已含改动，再清理本次用完的临时工作树、本地和远端 PR 分支及临时文件。保留长期分支、在用资源、未合入的工作和交付物。
- 两个开发分支推送并通过 Windows 验证后各发[滚动版](docs/windows-release.md)。主版正式发布走 `release/windows`。
