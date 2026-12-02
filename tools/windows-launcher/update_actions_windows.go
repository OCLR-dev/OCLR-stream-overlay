package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

// Pinned by the Windows packager after writing the exact distribution marker.
var portableMarkerDigest string

type launcherUpdateInfo struct {
	InstalledVersion string `json:"installedVersion"`
	Channel          string `json:"channel"`
	BuildNumber      int64  `json:"buildNumber"`
	LatestVersion    string `json:"latestVersion"`
	DownloadedBytes  int64  `json:"downloadedBytes"`
	TotalBytes       int64  `json:"totalBytes"`
	Online           bool   `json:"online"`
	Local            bool   `json:"local"`
}

func installedLauncherUpdate() updateTarget {
	exe, err := os.Executable()
	if err != nil {
		return updateTarget{}
	}
	target, err := readPinnedUpdateTarget(storage.packageDir, filepath.Base(exe), buildID, portableMarkerDigest)
	if err != nil {
		// Source builds and older packages do not identify their release channel.
		return updateTarget{}
	}
	return target
}

func readPinnedUpdateTarget(packageDir, exeName, build, digest string) (updateTarget, error) {
	var empty updateTarget
	if build == "" || !validUpdateDigest(digest) {
		return empty, errors.New("此启动器不含发行版本信息。")
	}
	marker, err := os.Open(filepath.Join(packageDir, filepath.FromSlash(updateMarker)))
	if err != nil {
		return empty, err
	}
	defer marker.Close()
	raw, err := io.ReadAll(io.LimitReader(marker, 8193))
	sum := sha256.Sum256(raw)
	if err != nil || len(raw) > 8192 || !strings.EqualFold(digest, hex.EncodeToString(sum[:])) {
		return empty, errors.New("安装包的发行版本信息校验失败。")
	}
	target, err := decodeUpdateMarker(bytes.NewReader(raw), build)
	if err != nil {
		return empty, err
	}
	if !strings.EqualFold(target.Executable, updateExecutableName(exeName)) {
		return empty, errors.New("启动器与已安装的发行版本不符。")
	}
	return target, nil
}

func (a *Launcher) GetUpdateInfo() launcherUpdateInfo {
	a.mu.Lock()
	defer a.mu.Unlock()
	t := a.installedUpdate
	info := launcherUpdateInfo{
		InstalledVersion: t.Version,
		Channel:          t.Channel,
		BuildNumber:      t.BuildNumber,
		DownloadedBytes:  a.downloadedBytes,
		TotalBytes:       a.downloadTotal,
		Online:           t.Channel == "stable",
		Local:            t.Channel == "preview" || t.Channel == "custom-match" || t.Channel == "custom-event",
	}
	if a.updateCandidate != nil {
		info.LatestVersion = a.updateCandidate.Version
	}
	return info
}

func (a *Launcher) OpenUpdateSource() {
	const workflow = "https://github.com/OCLR-dev/OCLR-stream-overlay/actions/workflows/windows-portable.yml"
	switch a.installedUpdate.Channel {
	case "preview":
		open(workflow)
	case "custom-match":
		open(workflow + "?query=branch%3Atest%2Fcustom-match")
	}
}

func (a *Launcher) CheckForUpdate() (launcherUpdateInfo, error) {
	if err := a.begin(); err != nil {
		return a.GetUpdateInfo(), err
	}
	defer a.finishUpdateAction()
	if !a.GetUpdateInfo().Online {
		return a.GetUpdateInfo(), errors.New("此版本没有在线更新渠道。")
	}
	var candidate *officialUpdate
	err := a.withUpdateRequest(func(ctx context.Context) error {
		var err error
		candidate, err = checkOfficialUpdate(ctx, a.installedUpdate.Version)
		return err
	})
	a.mu.Lock()
	a.updateCandidate = candidate
	a.mu.Unlock()
	return a.GetUpdateInfo(), err
}

func (a *Launcher) InstallUpdate() error {
	if err := a.begin(); err != nil {
		return err
	}
	defer a.finishUpdateAction()
	if !a.GetUpdateInfo().Online || a.updateCandidate == nil {
		return errors.New("请先检查可用更新。")
	}
	tmp, err := os.MkdirTemp("", "OCLR-download-")
	if err != nil {
		return fmt.Errorf("无法创建更新下载目录：%w", err)
	}
	defer os.RemoveAll(tmp)
	candidate := a.updateCandidate
	var archive string
	err = a.withUpdateRequest(func(ctx context.Context) error {
		var err error
		archive, err = downloadOfficialUpdate(ctx, candidate, tmp, func(received, total int64) {
			a.mu.Lock()
			a.downloadedBytes, a.downloadTotal = received, total
			a.mu.Unlock()
		})
		return err
	})
	if err != nil {
		return err
	}
	return a.installUpdateArchive(archive, candidate.SHA256, candidate.Version)
}

func (a *Launcher) InstallLocalUpdate() error {
	if err := a.begin(); err != nil {
		return err
	}
	defer a.finishUpdateAction()
	if !a.GetUpdateInfo().Local {
		return errors.New("此版本不接受本地更新包。")
	}
	archive, err := wruntime.OpenFileDialog(a.ctx, wruntime.OpenDialogOptions{
		Title:   "选择 OCLR 更新包",
		Filters: []wruntime.FileFilter{{DisplayName: "OCLR Windows 更新包", Pattern: "*.zip"}},
	})
	if err != nil {
		return fmt.Errorf("无法打开更新包选择窗口：%w", err)
	}
	if archive == "" {
		return nil
	}
	digest, err := localUpdateChecksum(archive)
	if err != nil {
		return err
	}
	return a.installUpdateArchive(archive, digest, "")
}

// The packager writes a single sha256sum record for the ZIP. Bind the digest
// to the selected filename, never to a path taken from the checksum file.
func localUpdateChecksum(archive string) (string, error) {
	if !strings.EqualFold(filepath.Ext(archive), ".zip") {
		return "", errors.New("请选择 Windows 更新 ZIP 文件。")
	}
	checksum, err := os.Open(archive + ".sha256")
	if err != nil {
		return "", errors.New("请将更新 ZIP 和随附的 .zip.sha256 文件放在同一目录。")
	}
	defer checksum.Close()
	const maxSize = 1024
	raw, err := io.ReadAll(io.LimitReader(checksum, maxSize+1))
	line := strings.TrimRight(string(raw), "\r\n")
	hash, name, found := strings.Cut(line, "  ")
	decoded, errHex := hex.DecodeString(hash)
	if err != nil || len(raw) > maxSize || !found || !strings.EqualFold(name, filepath.Base(archive)) || errHex != nil || len(decoded) != 32 {
		return "", errors.New("校验文件的格式或 ZIP 文件名不正确。请从同一次构建下载两个文件。")
	}
	return strings.ToLower(hash), nil
}

func checkUpdateCompatibility(current, next updateTarget) error {
	if current.Channel == "" || current.Channel != next.Channel || current.Package != next.Package ||
		current.Executable != next.Executable || current.TemplateHash != next.TemplateHash {
		return errors.New("更新包与当前版本的发行渠道、包名或比赛模板不符。")
	}
	order, err := compareStableVersions(next.Version, current.Version)
	if err != nil {
		return fmt.Errorf("无法比较更新版本：%w", err)
	}
	if order > 0 || (order == 0 && current.Channel != "stable" &&
		current.BuildNumber > 0 && next.BuildNumber > current.BuildNumber) {
		return nil
	}
	return errors.New("请选择版本号更高的更新包；同版本的 CI 包需要更新的构建编号。")
}

func (a *Launcher) installUpdateArchive(archive, digest, releaseVersion string) error {
	target, err := readPortableUpdateTarget(archive)
	if err != nil {
		return err
	}
	if releaseVersion != "" && target.Version != releaseVersion {
		return errors.New("更新包中的版本与 GitHub Release 不一致。")
	}
	if err := checkUpdateCompatibility(a.installedUpdate, target); err != nil {
		return err
	}
	prepared, err := preparePortableUpdate(archive, storage.packageDir, target, digest)
	if err != nil {
		return err
	}
	transferred := false
	defer func() {
		if !transferred {
			prepared.cleanup()
		}
	}()
	version := "v" + target.Version
	if target.BuildNumber > 0 && target.Channel != "stable" {
		version += fmt.Sprintf("（构建 %d）", target.BuildNumber)
	}
	body := "安装 " + version + " 时将保存比赛、暂时中断 OBS 输出并重新启动 OCLR。"
	if releaseVersion == "" {
		body += "\n\n选中的文件：" + filepath.Base(archive) + "。请确认此更新包来自可信的发布者。"
	}
	if !a.confirm("安装 OCLR 更新", body+"\n\n现在安装？") {
		return nil
	}
	running := a.service != nil && !a.service.exited()
	if running {
		a.update(func(s *launcherState) { s.Status = "stopping"; s.Notice = "正在保存比赛并安装更新…" })
		a.service.stop("operator update")
		if a.service.exitCode != 0 {
			a.startService()
			return errors.New("无法确认比赛已正常保存。更新已取消。")
		}
	}
	if err := prepared.start(); err != nil {
		if running {
			a.startService()
		}
		return fmt.Errorf("无法启动更新程序：%w", err)
	}
	transferred = true
	a.closing = true
	a.quitAllowed = true
	return nil
}

// A close request can interrupt a slow network operation. File replacement
// and the service save still run to completion after installation is accepted.
func (a *Launcher) withUpdateRequest(action func(context.Context) error) error {
	ctx, cancel := context.WithCancel(a.ctx)
	defer cancel()
	a.mu.Lock()
	a.cancelUpdateRequest = cancel
	a.mu.Unlock()
	err := action(ctx)
	a.mu.Lock()
	defer a.mu.Unlock()
	a.cancelUpdateRequest = nil
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return err
}

func (a *Launcher) finishUpdateAction() {
	quit := a.quitAllowed && a.closing
	a.mu.Lock()
	quit = quit || a.closeAfterUpdate
	a.closeAfterUpdate = false
	a.downloadedBytes, a.downloadTotal = 0, 0
	a.mu.Unlock()
	a.end()
	if quit {
		// Release the operation lock first; Wails calls beforeClose on Quit.
		wruntime.Quit(a.ctx)
	}
}
