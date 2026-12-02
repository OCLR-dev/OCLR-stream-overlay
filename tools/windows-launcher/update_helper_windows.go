package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
)

const updateHelperExe = "update-helper.exe"

func startUpdateProcess(exe string, args []string, handles ...windows.Handle) error {
	cmd := exec.Command(exe, args...)
	cmd.Dir = filepath.Dir(exe)
	attr := &syscall.SysProcAttr{HideWindow: filepath.Base(exe) == updateHelperExe}
	for _, handle := range handles {
		attr.AdditionalInheritedHandles = append(attr.AdditionalInheritedHandles, syscall.Handle(handle))
	}
	cmd.SysProcAttr = attr
	if err := cmd.Start(); err != nil {
		return err
	}
	_ = cmd.Process.Release()
	return nil
}

func thisUpdateProcessHandle() (windows.Handle, error) {
	return windows.OpenProcess(windows.SYNCHRONIZE, true, uint32(os.Getpid()))
}

func updateHandleArg(handle windows.Handle) string { return strconv.FormatUint(uint64(handle), 10) }

func parseUpdateHandle(value string) (windows.Handle, error) {
	n, err := strconv.ParseUint(value, 10, strconv.IntSize)
	if err != nil || n == 0 {
		return 0, errors.New("更新进程句柄无效")
	}
	return windows.Handle(n), nil
}

func (p *preparedUpdate) start() error {
	return p.startHelper("--apply-update", []string{p.target.Executable, p.manifestDigest})
}

func (p *preparedUpdate) startHelper(mode string, extra []string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	basename := filepath.Base(exe)
	if !strings.EqualFold(updateExecutableName(basename), p.target.Executable) || !sameExecutable(exe, filepath.Join(p.packageDir, basename)) {
		return errors.New("只能更新当前启动器的安装目录")
	}
	helper := filepath.Join(p.packageDir, p.stage, updateHelperExe)
	source, err := os.Open(exe)
	if err != nil {
		return err
	}
	defer source.Close()
	copy, err := os.OpenFile(helper, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0700)
	if err != nil {
		return err
	}
	_, err = io.Copy(copy, source)
	if err := errors.Join(err, copy.Close()); err != nil {
		return err
	}

	// Inherit a real process handle so even immediate exits and recycled PIDs
	// cannot race the wait. Keep the launcher's existing single-instance gate
	// alive during file replacement, including after the old process exits.
	parent, err := thisUpdateProcessHandle()
	if err != nil {
		return err
	}
	defer windows.CloseHandle(parent)
	name, err := windows.UTF16PtrFromString(instanceMutex)
	if err != nil {
		return err
	}
	mutex, err := windows.OpenMutex(windows.SYNCHRONIZE, true, name)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(mutex)
	args := append([]string{mode, updateHandleArg(parent), updateHandleArg(mutex)}, extra...)
	return startUpdateProcess(helper, args, parent, mutex)
}

func waitUpdateProcess(handle windows.Handle, milliseconds uint32) error {
	status, err := windows.WaitForSingleObject(handle, milliseconds)
	if err != nil {
		return err
	}
	if status != windows.WAIT_OBJECT_0 {
		return errors.New("等待启动器退出超时")
	}
	return nil
}

func runPortableUpdateHelper(args []string) int {
	if err := applyUpdateAfterExit(args); err != nil {
		message("无法完成更新：" + err.Error())
		return 1
	}
	return 0
}

func applyUpdateAfterExit(args []string) error {
	if len(args) != 4 || !recoveryExecutable(args[2]) || !validUpdateDigest(args[3]) {
		return errors.New("更新参数无效")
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
	releaseGate := func() {
		if mutex != 0 {
			windows.CloseHandle(mutex)
			mutex = 0
		}
	}
	defer releaseGate()

	helper, err := os.Executable()
	if err != nil {
		return err
	}
	stageDir := filepath.Dir(helper)
	stage, packageDir := filepath.Base(stageDir), filepath.Dir(stageDir)
	if !validUpdateStage(stage) || filepath.Base(helper) != updateHelperExe {
		return errors.New("更新临时目录无效")
	}
	if err := waitUpdateProcess(parent, 90000); err != nil {
		return err
	}
	executable := args[2]
	original := filepath.Join(packageDir, executable)
	handle, err := thisUpdateProcessHandle()
	if err != nil {
		releaseGate()
		return errors.Join(err, startUpdateProcess(original, nil))
	}
	defer windows.CloseHandle(handle)
	relaunch := func() error {
		releaseGate()
		return startUpdateProcess(original,
			[]string{"--finish-update", stage, updateHandleArg(handle)}, handle)
	}
	err = checkStagedUpdate(packageDir, stageDir, executable, args[3])
	if err == nil {
		err = applyPortableFiles(packageDir, stage, executable, relaunch)
	}
	var incomplete *incompleteUpdateRollback
	if errors.As(err, &incomplete) {
		return err
	} // Keep the recovery files.
	for _, dir := range []string{"files", "previous"} {
		_ = os.RemoveAll(filepath.Join(stageDir, dir))
	}
	if err != nil {
		// Notify before the relaunch so the new window only waits for a short
		// helper exit, even if the user takes time to dismiss the message.
		message("无法完成更新，已保留原版本：" + err.Error())
		if restartErr := relaunch(); restartErr != nil {
			return fmt.Errorf("重新开启原版本失败：%w", restartErr)
		}
	}
	return nil
}

func checkStagedUpdate(packageDir, stageDir, exe, digest string) error {
	current, err := readPinnedUpdateTarget(packageDir, exe, buildID, portableMarkerDigest)
	if err != nil {
		return err
	}
	files, err := os.OpenRoot(filepath.Join(stageDir, "files"))
	if err != nil {
		return err
	}
	defer files.Close()
	if err := verifyStagedUpdate(files, digest); err != nil {
		return err
	}
	marker, err := files.Open(updateMarker)
	if err != nil {
		return err
	}
	defer marker.Close()
	target, err := decodeUpdateMarker(marker, "")
	if err != nil {
		return err
	}
	return checkUpdateCompatibility(current, target)
}

// The helper re-opens the staged files after the old launcher exits. Verify them
// against the exact manifest from the ZIP the operator confirmed before applying.
func verifyStagedUpdate(files *os.Root, digest string) error {
	actual, err := updateFileHash(files, updateManifest)
	if err != nil {
		return err
	}
	if actual != digest {
		return errors.New("更新文件清单已更改")
	}
	expected, err := readUpdateManifest(files, updateManifest)
	if err != nil {
		return err
	}
	for name, sum := range expected {
		ok, err := updateFileExists(files, name)
		if err != nil {
			return err
		}
		if !ok {
			return fmt.Errorf("缺少更新文件 %q", name)
		}
		actual, err := updateFileHash(files, name)
		if err != nil {
			return err
		}
		if !strings.EqualFold(actual, sum) {
			return fmt.Errorf("更新文件校验失败 %q", name)
		}
	}
	return nil
}

func finishPortableUpdateCleanup(args []string) {
	if len(args) != 2 || !validUpdateStage(args[0]) {
		return
	}
	handle, err := parseUpdateHandle(args[1])
	if err != nil {
		return
	}
	defer windows.CloseHandle(handle)
	exe, err := os.Executable()
	if err != nil || strings.EqualFold(filepath.Base(exe), updateHelperExe) {
		return
	}
	if waitUpdateProcess(handle, 30000) != nil {
		return
	}
	stageDir := filepath.Join(filepath.Dir(exe), args[0])
	root, err := os.OpenRoot(filepath.Dir(exe))
	if err != nil {
		return
	}
	defer root.Close()
	// Only the private executable and its now-empty directory may remain.
	info, err := root.Lstat(args[0])
	if err != nil || skinReparsePoint(info) || !info.IsDir() {
		return
	}
	_ = os.Remove(filepath.Join(stageDir, updateHelperExe))
	_ = os.Remove(stageDir)
}

// Old updaters and shortcuts may still open OCLR.exe. Hand off to the
// renamed launcher only when it is a byte-for-byte copy of this executable.
func launchRenamedPortableExecutable(exe string) (bool, error) {
	if buildID == "" || !strings.EqualFold(filepath.Base(exe), legacyPortableLauncherExe) ||
		(len(os.Args) > 1 && os.Args[1] != "--finish-update") {
		return false, nil
	}
	root, err := os.OpenRoot(filepath.Dir(exe))
	if err != nil {
		return false, err
	}
	defer root.Close()
	exists, err := updateFileExists(root, portableLauncherExe)
	if err != nil || !exists {
		return false, err
	}
	original, err := updateFileHash(root, filepath.Base(exe))
	if err != nil {
		return false, err
	}
	renamed, err := updateFileHash(root, portableLauncherExe)
	if err != nil || renamed != original {
		return false, err
	}
	return true, startUpdateProcess(filepath.Join(root.Name(), portableLauncherExe), nil)
}
