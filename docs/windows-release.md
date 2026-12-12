# Windows 发布渠道

| 触发操作 | Windows 行为 |
| --- | --- |
| 推送 `main` | 验证并打包主版，更新 [rolling-preview](https://github.com/OCLR-dev/OCLR-stream-overlay/releases/tag/rolling-preview) |
| 推送 `test/custom-match` | 验证并打包自定义版，更新 [rolling-custom-match](https://github.com/OCLR-dev/OCLR-stream-overlay/releases/tag/rolling-custom-match) |
| 推送 `release/windows` | 仅打包该次推送的最新提交，验证成功后发布主版正式 Release |
| 向开发分支提 PR 或手动运行 Windows portable validation | 运行验证，不发布 Release |

[Windows 工作流](../.github/workflows/windows-portable.yml)按所在分支执行。[滚动发布脚本](../.github/scripts/publish-windows-rolling.sh)只更新仍是对应分支最新提交的构建，保留正式版的 Latest 标记。

## 发布已确认的 main 版本

```sh
git fetch origin
git switch release/windows
git merge --ff-only origin/main
git push origin release/windows
```

首次在本机使用该远端分支时，可用 `git switch --track origin/release/windows` 建立本地跟踪分支。没有本地修改时再切换分支。

也可以将已确认的更早提交快进到发布分支；不要求每个 main 提交都发布。如果快进失败，先检查两边历史，不使用强制推送覆盖已发布历史。

## 版本与验证

正式版提供 `OCLR-Windows-x64-v<版本>.zip`、同名 `.zip.sha256`、`OCLR-Windows-x64-v<版本>-Setup.exe` 和独立的 `OCLR-Windows-Guide.html`。安装程序为当前用户安装，默认路径为 `%LOCALAPPDATA%\Programs\OCLR`，并创建「OCLR Stream」开始菜单快捷方式。包内的 `OCLR.exe` 供旧版更新器和快捷方式使用，会启动 `OCLR Stream.exe`。CI 验证包使用仓库的 `package.json` 版本，Actions 产物名另附构建提交 SHA。

- 发布系列与起始补丁号由待发布提交的 `package.json` 版本指定。后续发布按同系列的现有标签递增，保留旧系列标签。
- 同一提交已经有 Windows 版本标签时，重跑沿用原版本，不重复增加版本号。
- 发布流程串行排队，正在打包及等待中的发布不会因下一次推送被取消。
- 一次推送即使包含多个开发提交，也只为分支顶端提交制作一个包。
- Windows CI 用应用内更新器验证成品 ZIP，并检查原生启动、安装及卸载。通过后才发布正式 Release，并更新 GitHub 的 Latest 版本。
- GitHub Release 的源码 SHA、标签归属及已有产物检查保持有效，普通发布不覆盖指向其他提交的版本标签。明确重发同一版本时，在待发布提交的说明末尾加入 `Windows-Republish: v<版本> <旧标签完整 SHA>`。CI 校验标签仍指向指定提交，完成验证后替换当前正式版的资产及标签。

## Tourney 皮肤

Windows CI 将 `assets/tourney-skin/User/` 下的文件打包为 `User.osk`，归档根目录直接包含 `skin.ini`。便携包将它放在 `OCLR Stream.exe` 同级，Actions 同时提供独立的 Tourney Skin 构建产物。

## 随包 tosu

每次 Windows 打包通过 GitHub latest release API 重新解析 tosu 的最新正式版，下载匹配 Windows x64 的 ZIP，校验 GitHub 提供的 SHA-256，并检查 exe 的 AMD64 格式。下载缓存按内容摘要识别，不缓存版本选择；查询或校验失败时构建失败，不回退旧版。

完整上游 ZIP 内容解压至 `tosu/`，缺少 `tosu.env` 时加入仓库的默认配置。包内 `tosu/bundled-release.json` 记录打包版本、资产与源代码提交；`licenses/tosu/` 附带对应源代码 ZIP、上游 LICENSE 与 GPL 全文。tosu 启用自动更新，因此清单不是当前运行版本报告。

`python -m unittest discover -s tools/packaging -p "test_*.py"` 验证最新版切换、校验失败和解压边界；Windows ZIP 验证另检查实际包内容及默认端口传递。
