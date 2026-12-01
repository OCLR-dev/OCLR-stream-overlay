package main

import (
	"archive/zip"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

func (a *Launcher) InstallTourneySkin() error {
	if err := a.begin(); err != nil {
		return err
	}
	defer a.end()
	s := a.Snapshot()
	if sameOsuInstallation(s.OsuPath, s.OsuStablePath) {
		return errors.New("请为 osu!Tourney 和 osu!Stable 选择不同目录中的 osu!.exe。")
	}
	exe, err := resolveOsuExecutable(s.OsuPath)
	if err != nil {
		return err
	}
	dir := filepath.Dir(exe)
	installed, err := installTourneySkin(dir, filepath.Join(storage.packageDir, "User.osk"), a.confirm)
	if err != nil {
		return fmt.Errorf("无法安装 Tourney Skin：%w", err)
	}
	if installed {
		a.update(func(s *launcherState) { s.Notice = "Tourney Skin 已安装到 " + filepath.Join(dir, "Skins", "User") })
	}
	return nil
}

func installTourneySkin(tourneyDir, archivePath string, confirm func(string, string) bool) (bool, error) {
	archive, err := zip.OpenReader(archivePath)
	if err != nil {
		return false, fmt.Errorf("请确认 Windows 便携包已完整解压，且启动器旁有有效的 User.osk：%w", err)
	}
	defer archive.Close()
	tourney, err := os.OpenRoot(tourneyDir)
	if err != nil {
		return false, err
	}
	defer tourney.Close()
	if err := tourney.Mkdir("Skins", 0755); err != nil && !errors.Is(err, fs.ErrExist) {
		return false, err
	}
	// Open the directory without delete sharing to pin its name during the final
	// same-volume directory moves. Refuse junctions and other reparse points.
	skins, err := os.OpenRoot(filepath.Join(tourneyDir, "Skins"))
	if err != nil {
		return false, err
	}
	defer skins.Close()
	info, err := tourney.Lstat("Skins")
	if err != nil {
		return false, err
	}
	pinned, err := skins.Stat(".")
	if err != nil {
		return false, err
	}
	if !info.IsDir() || skinReparsePoint(info) || !os.SameFile(info, pinned) {
		return false, errors.New("Skins 必须是所选 Tourney 目录中的普通目录。")
	}
	err = checkSkinDirectory(skins, "User")
	exists := err == nil
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return false, err
	}
	if exists && !confirm("更新 Tourney Skin", filepath.Join(tourneyDir, "Skins", "User")+" 已存在。安装将替换同名文件，保留其他文件。继续安装？") {
		return false, nil
	}

	// Stage and validate the entire archive before changing the installed skin.
	stage := ".oclr-skin-" + rand.Text()
	if err := skins.Mkdir(stage, 0755); err != nil {
		return false, err
	}
	defer skins.RemoveAll(stage)
	if err := stageTourneySkin(skins, stage, &archive.Reader, exists); err != nil {
		return false, err
	}
	user := filepath.Join(skins.Name(), "User")
	previous := stage + "-previous"
	backup := filepath.Join(skins.Name(), previous)
	if exists {
		if err := os.Rename(user, backup); err != nil {
			return false, err
		}
	}
	if err := os.Rename(filepath.Join(skins.Name(), stage), user); err != nil {
		if exists {
			if restore := os.Rename(backup, user); restore != nil {
				return false, fmt.Errorf("原有皮肤保存在 %s：%w", backup, errors.Join(err, restore))
			}
		}
		return false, err
	}
	if exists {
		_ = skins.RemoveAll(previous)
	}
	return true, nil
}

func checkSkinDirectory(root *os.Root, name string) error {
	info, err := root.Lstat(name)
	if err != nil {
		return err
	}
	if !info.IsDir() || skinReparsePoint(info) {
		return fmt.Errorf("%s 必须是普通目录。", filepath.Join(root.Name(), name))
	}
	return nil
}

func skinReparsePoint(info fs.FileInfo) bool {
	attributes := info.Sys().(*syscall.Win32FileAttributeData)
	return attributes.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

func stageTourneySkin(skins *os.Root, stage string, archive *zip.Reader, exists bool) error {
	dest, err := skins.OpenRoot(stage)
	if err != nil {
		return err
	}
	defer dest.Close()
	// The bundled skin is about 8 MiB. Bound extraction even if the OSK was replaced.
	const maxSize = 256 << 20
	var total uint64
	for _, member := range archive.File {
		name := strings.TrimSuffix(member.Name, "/")
		path, err := filepath.Localize(name)
		if err != nil || name == "." || strings.ContainsAny(name, "<>\"|?*") {
			return fmt.Errorf("User.osk 含有无效路径 %q。", member.Name)
		}
		for component := range strings.SplitSeq(name, "/") {
			if strings.HasSuffix(component, ".") || strings.HasSuffix(component, " ") {
				return fmt.Errorf("User.osk 含有无效路径 %q。", member.Name)
			}
		}
		if !member.Mode().IsDir() && !member.Mode().IsRegular() {
			return fmt.Errorf("User.osk 含有不支持的文件 %q。", member.Name)
		}
		if member.Mode().IsDir() {
			if err := dest.MkdirAll(path, 0755); err != nil {
				return err
			}
			continue
		}
		if member.UncompressedSize64 > maxSize-total {
			return errors.New("User.osk 的解压大小超过限制。")
		}
		total += member.UncompressedSize64
		if err := dest.MkdirAll(filepath.Dir(path), 0755); err != nil {
			return err
		}
		input, err := member.Open()
		if err != nil {
			return err
		}
		if err := writeSkinFile(dest, path, input); err != nil {
			return err
		}
	}
	if info, err := dest.Stat("skin.ini"); err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("User.osk 根目录缺少有效的 skin.ini。")
	}
	if !exists {
		return nil
	}
	old, err := skins.OpenRoot("User")
	if err != nil {
		return err
	}
	defer old.Close()
	return fs.WalkDir(old.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || name == "." {
			return err
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if skinReparsePoint(info) || (!info.IsDir() && !info.Mode().IsRegular()) {
			return fmt.Errorf("现有皮肤含有链接或特殊文件：%s", name)
		}
		if info.IsDir() {
			return dest.MkdirAll(name, 0755)
		}
		if bundled, err := dest.Stat(name); err == nil && bundled.Mode().IsRegular() {
			return nil // Keep the newly extracted version of a matching file.
		}
		input, err := old.Open(name)
		if err != nil {
			return err
		}
		return writeSkinFile(dest, name, input)
	})
}

func writeSkinFile(dest *os.Root, name string, input io.ReadCloser) error {
	defer input.Close()
	output, err := dest.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if err != nil {
		return err
	}
	_, err = io.Copy(output, input)
	return errors.Join(err, output.Close())
}
