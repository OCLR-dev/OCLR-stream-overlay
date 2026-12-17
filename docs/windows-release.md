# Windows 发布渠道

| 触发操作 | Windows 行为 |
| --- | --- |
| 推送 `main` | 验证并打包主版，更新 [rolling-preview](https://github.com/OCLR-dev/OCLR-stream-overlay/releases/tag/rolling-preview) |
| 推送 `test/custom-match` | 验证并打包通用赛事版（`Tourney-Overlay-Windows-x64`），更新 [rolling-custom-match](https://github.com/OCLR-dev/OCLR-stream-overlay/releases/tag/rolling-custom-match) |
| 推送 `release/windows` | 仅打包该次推送的最新提交，验证成功后发布主版正式 Release |
| 向开发分支提 PR 或手动运行 Windows portable validation | 运行验证，不发布 Release |

[Windows 工作流](../.github/workflows/windows-portable.yml)按所在分支执行。[滚动发布脚本](../.github/scripts/publish-windows-rolling.sh)只更新仍是对应分支最新提交的构建，保留正式版的 Latest 标记。

## 通用赛事版构建

面向 `test/custom-match` 的 PR 验证启动器、前端、测试和比赛皮肤，合入后由分支推送触发完整的 Windows ZIP（`Tourney-Overlay-Windows-x64`）验证与滚动发布。赛事定制包只接受与原模板匹配的本地更新。

- 通用版下载、存储和赛事定制见 [通用赛事版 Windows 使用说明](custom-match-windows.md)。
- 主版正式发布的分支操作、版本号与验收流程见 [main 发布说明](https://github.com/OCLR-dev/OCLR-stream-overlay/blob/main/docs/windows-release.md)。
