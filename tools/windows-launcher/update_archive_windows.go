package main

import (
	"archive/zip"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

// The ZIP root is a distribution label, independent of the user's installation directory.
type updateTarget struct {
	Version, Channel, Package, Executable, TemplateHash string
	BuildNumber                                         int64
}

const portableLauncherExe = "OCLR Stream.exe"
const legacyPortableLauncherExe = "OCLR.exe"

// Main packages keep the same updater and journal identity across the filename change.
func updateExecutableName(name string) string {
	if strings.EqualFold(name, portableLauncherExe) {
		return legacyPortableLauncherExe
	}
	return name
}

const updateManifest = "SHA256SUMS.json"
const updateMarker = "app/portable-build.json"
const updateUnpackedLimit = 1 << 30

var updateVersionPattern = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)
var updateLabelPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$`)

func validUpdateDigest(value string) bool {
	_, err := hex.DecodeString(value)
	return len(value) == 64 && err == nil
}

func decodeUpdateMarker(reader io.Reader, expectedBuild string) (updateTarget, error) {
	var marker struct {
		Version, UpdateChannel, Label, Architecture, Build, TemplateHash string
		BuildNumber                                                      int64
		Template                                                         bool
	}
	var result updateTarget
	if err := json.NewDecoder(io.LimitReader(reader, 8192)).Decode(&marker); err != nil {
		return result, err
	}
	if !validUpdateDigest(marker.Build) || (expectedBuild != "" && marker.Build != expectedBuild) ||
		marker.Architecture != "x64" || !updateLabelPattern.MatchString(marker.Label) ||
		!updateVersionPattern.MatchString(marker.Version) || marker.BuildNumber < 0 {
		return result, errors.New("安装包版本或构建识别无效")
	}
	exe := legacyPortableLauncherExe
	switch marker.UpdateChannel {
	case "stable", "preview":
		if marker.Label != "OCLR-Windows-x64" {
			return result, errors.New("主程序安装包名称不符")
		}
	case "custom-match", "custom-event":
		exe = "OCLR-Custom-Match.exe"
		if marker.UpdateChannel == "custom-match" && marker.Label != "OCLR-Custom-Match-Windows-x64" {
			return result, errors.New("Custom-Match 安装包名称不符")
		}
	default:
		return result, errors.New("未知的更新渠道")
	}
	if marker.Template != (marker.TemplateHash != "") || (marker.Template && (marker.UpdateChannel != "custom-event" || !validUpdateDigest(marker.TemplateHash))) {
		return result, errors.New("赛事模板识别无效")
	}
	result = updateTarget{Version: marker.Version, Channel: marker.UpdateChannel, Package: marker.Label,
		Executable: exe, TemplateHash: marker.TemplateHash, BuildNumber: marker.BuildNumber}
	return result, nil
}

func archiveUpdateTarget(z *zip.Reader) (updateTarget, error) {
	var found updateTarget
	for _, entry := range z.File {
		label, name, ok := strings.Cut(entry.Name, "/")
		if !ok || name != updateMarker {
			continue
		}
		if found.Package != "" || entry.UncompressedSize64 > 8192 {
			return updateTarget{}, errors.New("更新包的构建信息重复或过大")
		}
		f, err := entry.Open()
		if err != nil {
			return updateTarget{}, err
		}
		found, err = decodeUpdateMarker(f, "")
		f.Close()
		if err != nil {
			return updateTarget{}, err
		}
		if label != found.Package {
			return updateTarget{}, errors.New("更新包目录名称不符")
		}
	}
	if found.Package == "" {
		return updateTarget{}, errors.New("缺少更新包构建信息")
	}
	return found, nil
}

func readPortableUpdateTarget(archivePath string) (updateTarget, error) {
	f, err := os.Open(archivePath)
	if err != nil {
		return updateTarget{}, err
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil {
		return updateTarget{}, err
	}
	if !stat.Mode().IsRegular() || stat.Size() > updateUnpackedLimit {
		return updateTarget{}, errors.New("更新文件过大或格式不符")
	}
	z, err := zip.NewReader(f, stat.Size())
	if err != nil {
		return updateTarget{}, err
	}
	return archiveUpdateTarget(z)
}

func validUpdatePath(name string) bool {
	if _, err := filepath.Localize(name); err != nil || name == "." || strings.ContainsAny(name, "<>\"|?*~") {
		return false
	}
	for part := range strings.SplitSeq(name, "/") {
		if strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") || strings.IndexFunc(part, func(c rune) bool { return c < 32 }) >= 0 {
			return false
		}
	}
	top, _, _ := strings.Cut(strings.ToLower(name), "/")
	return !strings.HasPrefix(top, ".") && top != "oclr-data" && top != "oclr-portable"
}

func readUpdateManifest(root *os.Root, filename string) (map[string]string, error) {
	f, err := root.Open(filename)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > 8<<20 {
		return nil, errors.New("安装包文件清单无效")
	}
	var items map[string]string
	if err := json.NewDecoder(f).Decode(&items); err != nil {
		return nil, err
	}
	keys := map[string]bool{}
	for name, digest := range items {
		key := strings.ToLower(name)
		if !validUpdatePath(name) || strings.EqualFold(name, updateManifest) || keys[key] || !validUpdateDigest(digest) {
			return nil, fmt.Errorf("安装包清单含有无效文件 %q", name)
		}
		keys[key] = true
	}
	return items, nil
}

type preparedUpdate struct {
	packageDir, stage string
	target            updateTarget
	manifestDigest    string
}

func (p *preparedUpdate) cleanup() {
	if validUpdateStage(p.stage) {
		_ = os.RemoveAll(filepath.Join(p.packageDir, p.stage))
	}
}

func validUpdateStage(name string) bool {
	suffix, ok := strings.CutPrefix(name, ".oclr-update-")
	return ok && len(suffix) >= 26 && len(suffix) <= 128 && strings.Trim(suffix, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") == ""
}

// Hash and extract from the same open file. All writes until hand-off are in a new,
// private directory on the installation volume; the live application can still run.
func preparePortableUpdate(archivePath, packageDir string, target updateTarget, expectedSHA256 string) (*preparedUpdate, error) {
	f, err := os.Open(archivePath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	h := sha256.New()
	size, err := io.Copy(h, io.LimitReader(f, updateUnpackedLimit+1))
	if err != nil {
		return nil, err
	}
	if size > updateUnpackedLimit || !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), expectedSHA256) {
		return nil, errors.New("更新 ZIP 文件 SHA-256 验证失败")
	}
	z, err := zip.NewReader(f, size)
	if err != nil {
		return nil, err
	}
	actual, err := archiveUpdateTarget(z)
	if err != nil {
		return nil, err
	}
	if actual != target {
		return nil, errors.New("选取的更新包已更改")
	}
	p := &preparedUpdate{packageDir: packageDir, stage: ".oclr-update-" + rand.Text(), target: target}
	stage := filepath.Join(packageDir, p.stage)
	if err := os.Mkdir(stage, 0700); err != nil {
		return nil, err
	}
	files := filepath.Join(stage, "files")
	if err = os.Mkdir(files, 0700); err == nil {
		err = p.stageFiles(files, z)
	}
	if err == nil {
		err = p.preflight()
	}
	if err != nil {
		p.cleanup()
		return nil, err
	}
	return p, nil
}

func (p *preparedUpdate) preflight() error {
	root, err := os.OpenRoot(p.packageDir)
	if err != nil {
		return err
	}
	defer root.Close()
	changes, err := updatePlan(root, p.stage, p.target.Executable)
	if err != nil {
		return err
	}
	for _, change := range changes {
		if change.old && strings.EqualFold(change.name, "tosu/tosu.exe") &&
			findExecutableProcess(filepath.Join(p.packageDir, "tosu", "tosu.exe")) == processRunning {
			return errors.New("此更新需要替换正在运行的 tosu.exe。请关闭内置 tosu 后重试。")
		}
	}
	return nil
}

func (p *preparedUpdate) stageFiles(dir string, z *zip.Reader) error {
	if len(z.File) > 65536 {
		return errors.New("更新包文件数量过多")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	digests := map[string]string{}
	seen := map[string]bool{}
	var total uint64
	for _, entry := range z.File {
		name, ok := strings.CutPrefix(entry.Name, p.target.Package+"/")
		if !ok {
			return fmt.Errorf("安装包目录不符 %q", entry.Name)
		}
		if entry.FileInfo().IsDir() {
			if name == "" || validUpdatePath(strings.TrimSuffix(name, "/")) {
				continue
			}
		}
		if !validUpdatePath(name) || !entry.Mode().IsRegular() || seen[strings.ToLower(name)] {
			return fmt.Errorf("更新包含有无效或重复文件 %q", name)
		}
		seen[strings.ToLower(name)] = true
		if entry.UncompressedSize64 > updateUnpackedLimit-total {
			return errors.New("更新包解压缩大小超出限制")
		}
		total += entry.UncompressedSize64
		if err := root.MkdirAll(path.Dir(name), 0755); err != nil {
			return err
		}
		in, err := entry.Open()
		if err != nil {
			return err
		}
		out, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
		if err != nil {
			in.Close()
			return err
		}
		h := sha256.New()
		n, writeErr := io.Copy(io.MultiWriter(out, h), io.LimitReader(in, int64(entry.UncompressedSize64)+1))
		if err := errors.Join(writeErr, out.Close(), in.Close()); err != nil {
			return err
		}
		if uint64(n) != entry.UncompressedSize64 {
			return errors.New("更新包文件长度不符")
		}
		digests[name] = hex.EncodeToString(h.Sum(nil))
	}
	expected, err := readUpdateManifest(root, updateManifest)
	if err != nil {
		return err
	}
	p.manifestDigest = digests[updateManifest]
	delete(digests, updateManifest)
	if len(expected) != len(digests) || expected[p.target.Executable] == "" || expected[updateMarker] == "" || expected["runtime/node.exe"] == "" {
		return errors.New("更新包缺少完整的文件清单")
	}
	for name, digest := range digests {
		if !strings.EqualFold(expected[name], digest) {
			return fmt.Errorf("安装包文件 SHA-256 不符 %q", name)
		}
	}
	return nil
}
