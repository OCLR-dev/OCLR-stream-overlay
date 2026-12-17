package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

const updateJournalFile = "recovery.json"

type journalFile struct {
	Name    string
	Existed bool
}

type updateJournal struct {
	WriterPID   uint32
	Executable  string
	OldManifest string
	NewManifest string
	Files       []journalFile
}

// Publish the journal only after every backup exists, and before changing the live tree.
func beginUpdateJournal(root *os.Root, stage, exe string, changes []updateChange) error {
	previous := path.Join(stage, "previous", updateManifest)
	incoming := path.Join(stage, "incoming-manifest")
	if err := backupUpdateFile(root, path.Join(stage, "files", updateManifest), incoming); err != nil {
		return err
	}
	oldHash, err := updateFileHash(root, previous)
	if err != nil {
		return err
	}
	newHash, err := updateFileHash(root, incoming)
	if err != nil {
		return err
	}
	record := updateJournal{WriterPID: uint32(os.Getpid()), Executable: exe, OldManifest: oldHash, NewManifest: newHash}
	for _, change := range changes {
		record.Files = append(record.Files, journalFile{change.name, change.old})
	}
	temp := path.Join(stage, "recovery.tmp")
	f, err := root.OpenFile(temp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if err := errors.Join(json.NewEncoder(f).Encode(record), f.Sync(), f.Close()); err != nil {
		return err
	}
	return moveUpdateFile(root, temp, path.Join(stage, updateJournalFile))
}

func finishUpdateJournal(root *os.Root, stage string) error {
	if err := removeUpdateFile(root, path.Join(stage, updateJournalFile)); err != nil {
		return err
	}
	_ = root.Remove(path.Join(stage, "incoming-manifest"))
	return nil
}

func recoveryDigest(root *os.Root, name string) (string, error) {
	ok, err := updateFileExists(root, name)
	if err != nil || !ok {
		return "", err
	}
	return updateFileHash(root, name)
}

// Check all paths and hashes before restoring anything. Refuse to overwrite files
// a user changed after the interruption. Backups remain intact across retries.
func restoreInterruptedUpdate(root *os.Root, stage, exe string) error {
	if !validUpdateStage(stage) || !recoveryExecutable(exe) {
		return errors.New("更新恢复目录或程序名无效")
	}
	recordPath := path.Join(stage, updateJournalFile)
	ok, err := updateFileExists(root, recordPath)
	if err != nil || !ok {
		return errors.New("无法读取更新恢复记录")
	}
	f, err := root.Open(recordPath)
	if err != nil {
		return err
	}
	var record updateJournal
	reader := &io.LimitedReader{R: f, N: 8 << 20}
	err = json.NewDecoder(reader).Decode(&record)
	f.Close()
	if err != nil || reader.N == 0 || !strings.EqualFold(record.Executable, exe) || len(record.Files) == 0 || len(record.Files) > 65536 ||
		!validUpdateDigest(record.OldManifest) || !validUpdateDigest(record.NewManifest) {
		return errors.New("更新恢复记录无效")
	}
	previous := path.Join(stage, "previous")
	oldList, newList := path.Join(previous, updateManifest), path.Join(stage, "incoming-manifest")
	for name, want := range map[string]string{oldList: record.OldManifest, newList: record.NewManifest} {
		actual, err := recoveryDigest(root, name)
		if err != nil || actual != want {
			return fmt.Errorf("无法验证更新恢复清单 %q", name)
		}
	}
	old, err := readUpdateManifest(root, oldList)
	if err != nil {
		return err
	}
	next, err := readUpdateManifest(root, newList)
	if err != nil {
		return err
	}
	if old[exe] == "" || next[exe] == "" || old[updateMarker] == "" || next[updateMarker] == "" {
		return errors.New("更新恢复清单与安装目录不符")
	}
	old[updateManifest], next[updateManifest] = record.OldManifest, record.NewManifest
	// At any valid interruption the executable and live manifest are each
	// an exact member of either the old distribution or its replacement.
	for _, name := range []string{exe, updateManifest} {
		digest, err := recoveryDigest(root, name)
		if err != nil || digest == "" || (digest != old[name] && digest != next[name]) {
			return fmt.Errorf("安装文件与更新恢复清单不符 %q", name)
		}
	}
	var restore []journalFile
	seen := map[string]bool{}
	for _, entry := range record.Files {
		name := entry.Name
		key := strings.ToLower(name)
		before, after := old[name], next[name]
		if !validUpdatePath(name) || seen[key] || (before == "" && after == "") || (entry.Existed && before == "") {
			return fmt.Errorf("更新恢复路径无效 %q", name)
		}
		seen[key] = true
		if entry.Existed {
			original, err := recoveryDigest(root, path.Join(previous, name))
			if err != nil || original != before {
				return fmt.Errorf("备份校验失败 %q", name)
			}
		}
		current, err := recoveryDigest(root, name)
		if err != nil {
			return err
		}
		if (entry.Existed && current == before) || (!entry.Existed && current == "") {
			continue
		}
		if current != "" && current != after {
			return fmt.Errorf("文件已在更新中断后修改 %q", name)
		}
		restore = append(restore, entry)
	}
	if !seen[strings.ToLower(updateManifest)] {
		return errors.New("更新恢复记录缺少软件包清单")
	}
	for _, entry := range restore {
		if entry.Existed {
			if err := restoreUpdateFile(root, stage, entry.Name); err != nil {
				return err
			}
		} else if err := removeUpdateFile(root, entry.Name); err != nil {
			return err
		}
	}
	return finishUpdateJournal(root, stage)
}

func recoveryExecutable(name string) bool {
	return strings.EqualFold(name, "OCLR.exe") || strings.EqualFold(name, "Tourney-Overlay.exe") || strings.EqualFold(name, "OCLR-Custom-Match.exe")
}

// A manual launch can win the single-instance gate in the brief handoff between
// the updater and the new GUI. Wait for the writer itself, never the instance gate.
func waitForUpdateWriter(root *os.Root, stage string) error {
	name := path.Join(stage, updateJournalFile)
	f, err := root.Open(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var owner struct{ WriterPID uint32 }
	err = json.NewDecoder(io.LimitReader(f, 8<<20)).Decode(&owner)
	f.Close()
	if err != nil {
		return err
	}
	if owner.WriterPID == 0 {
		return nil
	}
	handle, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, owner.WriterPID)
	// After reboot the recorded PID may belong to an inaccessible system
	// process. The original same-user helper was queryable by this launcher.
	if errors.Is(err, windows.ERROR_INVALID_PARAMETER) || errors.Is(err, windows.ERROR_ACCESS_DENIED) {
		return nil
	}
	if err != nil {
		return err
	}
	defer windows.CloseHandle(handle)
	var image [32768]uint16
	size := uint32(len(image))
	if err := windows.QueryFullProcessImageName(handle, 0, &image[0], &size); err != nil {
		return err
	}
	if !sameExecutable(windows.UTF16ToString(image[:size]), filepath.Join(root.Name(), stage, updateHelperExe)) {
		return nil
	}
	return waitUpdateProcess(handle, 90000)
}

// Called after the launcher's single-instance check, before starting Node or Wails.
func resumeInterruptedUpdate(packageDir, exe string) (bool, error) {
	if buildID == "" || !recoveryExecutable(exe) {
		return false, nil
	}
	root, err := os.OpenRoot(packageDir)
	if err != nil {
		return false, err
	}
	defer root.Close()
	dirs, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return false, err
	}
	pending := ""
	for _, dir := range dirs {
		if !dir.IsDir() || !validUpdateStage(dir.Name()) {
			continue
		}
		exists, err := updateFileExists(root, path.Join(dir.Name(), updateJournalFile))
		if err != nil {
			return false, err
		}
		if !exists {
			continue
		}
		if err := waitForUpdateWriter(root, dir.Name()); err != nil {
			return false, err
		}
		exists, err = updateFileExists(root, path.Join(dir.Name(), updateJournalFile))
		if err != nil {
			return false, err
		}
		if !exists {
			continue
		}
		if pending != "" {
			return false, errors.New("发现多个未完成的更新，请保留备份并手动还原")
		}
		pending = dir.Name()
	}
	if pending == "" {
		return false, nil
	}
	// Run a copy of the current installed executable. Never execute a leftover
	// file from an interrupted update just because it is named like a helper.
	p := &preparedUpdate{packageDir: packageDir, stage: ".oclr-update-" + rand.Text(), target: updateTarget{Executable: exe}}
	if err := root.Mkdir(p.stage, 0700); err != nil {
		return false, err
	}
	if err := p.startHelper("--recover-update", []string{pending, exe}); err != nil {
		p.cleanup()
		return false, err
	}
	return true, nil
}

func recoverUpdateAfterExit(args []string) error {
	if len(args) != 4 || !validUpdateStage(args[2]) || !recoveryExecutable(args[3]) {
		return errors.New("更新恢复参数无效")
	}
	parent, err := parseUpdateHandle(args[0])
	if err != nil {
		return err
	}
	defer windows.CloseHandle(parent)
	mutex, err := parseUpdateHandle(args[1])
	if err != nil {
		return err
	}
	defer func() {
		if mutex != 0 {
			windows.CloseHandle(mutex)
		}
	}()
	helper, err := os.Executable()
	if err != nil {
		return err
	}
	helperDir := filepath.Dir(helper)
	helperStage, packageDir := filepath.Base(helperDir), filepath.Dir(helperDir)
	if filepath.Base(helper) != updateHelperExe || !validUpdateStage(helperStage) || helperStage == args[2] {
		return errors.New("更新恢复程序路径无效")
	}
	if err := waitUpdateProcess(parent, 90000); err != nil {
		return err
	}
	root, err := os.OpenRoot(packageDir)
	if err != nil {
		return err
	}
	defer root.Close()
	if err := restoreInterruptedUpdate(root, args[2], args[3]); err != nil {
		return fmt.Errorf("还原失败。备份位置 %s：%w", filepath.Join(packageDir, args[2], "previous"), err)
	}
	// The updater owns this randomly generated stage and validated its journal.
	_ = root.RemoveAll(args[2])
	windows.CloseHandle(mutex)
	mutex = 0
	handle, err := thisUpdateProcessHandle()
	if err != nil {
		return errors.Join(err, startUpdateProcess(filepath.Join(packageDir, args[3]), nil))
	}
	defer windows.CloseHandle(handle)
	return startUpdateProcess(filepath.Join(packageDir, args[3]), []string{"--finish-update", helperStage, updateHandleArg(handle)}, handle)
}
