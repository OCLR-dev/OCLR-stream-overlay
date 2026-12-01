package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sort"
	"strings"

	"golang.org/x/sys/windows"
)

func updateFileHash(root *os.Root, name string) (string, error) {
	f, err := root.Open(name)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Refuse redirects (including junctions within the package) and non-files.
// An absent ancestor means the new file and its parents can be created.
func updateFileExists(root *os.Root, name string) (bool, error) {
	at := "."
	for part := range strings.SplitSeq(name, "/") {
		at = path.Join(at, part)
		info, err := root.Lstat(at)
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if skinReparsePoint(info) || (at == name && !info.Mode().IsRegular()) || (at != name && !info.IsDir()) {
			return false, fmt.Errorf("更新路径含有链接或不是普通文件 %q", at)
		}
	}
	return true, nil
}

type updateChange struct {
	name      string
	old, next bool
}

func updatePlan(root *os.Root, stage, exe string) ([]updateChange, error) {
	if _, err := updateFileExists(root, updateManifest); err != nil {
		return nil, err
	}
	old, err := readUpdateManifest(root, updateManifest)
	if err != nil {
		return nil, err
	}
	next, err := readUpdateManifest(root, path.Join(stage, "files", updateManifest))
	if err != nil {
		return nil, err
	}
	if old[exe] == "" || old[updateMarker] == "" || next[exe] == "" {
		return nil, errors.New("安装目录与安装包清单不符")
	}
	// Keep a single spelling of each Windows file across the two manifests.
	paths := map[string]string{}
	for _, manifest := range []map[string]string{old, next} {
		for name := range manifest {
			key := strings.ToLower(name)
			if other, ok := paths[key]; ok && other != name {
				return nil, fmt.Errorf("安装包路径大小写冲突 %q", name)
			}
			paths[key] = name
		}
	}
	var changes []updateChange
	for _, name := range paths {
		exists, err := updateFileExists(root, name)
		if err != nil {
			return nil, err
		}
		previous, incoming := old[name], next[name]
		if exists {
			if preserveUpdateFile(name) {
				continue
			}
			if previous == "" {
				return nil, fmt.Errorf("更新会覆盖安装包以外的文件 %q", name)
			}
			if strings.EqualFold(previous, incoming) {
				continue
			}
			// Verify existing managed files, including locally upgraded tosu binaries.
			// Keep user changes to bundled tosu and obsolete locally edited files.
			actual, err := updateFileHash(root, name)
			if err != nil {
				return nil, err
			}
			if strings.EqualFold(actual, incoming) {
				continue
			}
			if !strings.EqualFold(actual, previous) {
				if strings.HasPrefix(strings.ToLower(name), "tosu/") || incoming == "" {
					continue
				}
				return nil, fmt.Errorf("安装包文件已在本机修改 %q，请先备份并还原该文件", name)
			}
		}
		if exists || incoming != "" {
			changes = append(changes, updateChange{name, exists, incoming != ""})
		}
	}
	sort.Slice(changes, func(i, j int) bool { return changes[i].name < changes[j].name })
	return append(changes, updateChange{updateManifest, true, true}), nil
}

func preserveUpdateFile(name string) bool {
	switch strings.ToLower(name) {
	case "tosu/tosu.env", "app/match-template.json", "比赛配置.json", "图池录入.txt":
		return true
	}
	return false
}

func backupUpdateFile(root *os.Root, source, backup string) error {
	if err := root.MkdirAll(path.Dir(backup), 0700); err != nil {
		return err
	}
	if err := root.Link(source, backup); err == nil {
		return nil
	}
	// Removable FAT/exFAT drives may not support hard links.
	in, err := root.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := root.OpenFile(backup, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	return errors.Join(err, out.Sync(), out.Close())
}

type incompleteUpdateRollback struct{ err error }

func (e *incompleteUpdateRollback) Error() string { return e.err.Error() }

// Use the Win32 same-volume replace operation. Pin the ordinary source and
// destination directories while resolving the paths for MoveFileExW (os.Rename).
func moveUpdateFile(root *os.Root, from, to string) error {
	src, err := root.OpenRoot(path.Dir(from))
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := root.OpenRoot(path.Dir(to))
	if err != nil {
		return err
	}
	defer dst.Close()
	if ok, err := updateFileExists(root, from); !ok || err != nil {
		if err != nil {
			return err
		}
		return fs.ErrNotExist
	}
	if _, err := updateFileExists(root, to); err != nil {
		return err
	}
	return os.Rename(filepath.Join(src.Name(), path.Base(from)), filepath.Join(dst.Name(), path.Base(to)))
}

func removeUpdateFile(root *os.Root, name string) error {
	if _, err := updateFileExists(root, name); err != nil {
		return err
	}
	return root.Remove(name)
}

// Keep the journal's backup intact so interrupted recovery can itself be retried.
func restoreUpdateFile(root *os.Root, stage, name string) error {
	temp := path.Join(stage, "restore-"+rand.Text())
	if err := backupUpdateFile(root, path.Join(stage, "previous", name), temp); err != nil {
		return err
	}
	defer root.Remove(temp)
	return moveUpdateFile(root, temp, name)
}

// New files replace existing files with same-volume renames. Backups are retained
// until the updated launcher starts, allowing a failed launch to be rolled back too.
func applyPortableFiles(packageDir, stage, exe string, relaunch func() error) error {
	root, err := os.OpenRoot(packageDir)
	if err != nil {
		return err
	}
	defer root.Close()
	changes, err := updatePlan(root, stage, exe)
	if err != nil {
		return err
	}
	for _, change := range changes {
		if change.old {
			err = backupUpdateFile(root, change.name, path.Join(stage, "previous", change.name))
		}
		if err != nil {
			return err
		}
	}
	if err = beginUpdateJournal(root, stage, exe, changes); err != nil {
		return err
	}
	var done []updateChange
	for _, change := range changes {
		if change.next {
			err = root.MkdirAll(path.Dir(change.name), 0755)
			if err == nil {
				err = moveUpdateFile(root, path.Join(stage, "files", change.name), change.name)
			}
		} else {
			err = removeUpdateFile(root, change.name)
		}
		if err != nil {
			break
		}
		done = append(done, change)
	}
	if err == nil {
		err = relaunch()
	}
	if err == nil {
		if err := finishUpdateJournal(root, stage); err != nil {
			return &incompleteUpdateRollback{err}
		}
		return nil
	}
	original := err
	var rollbackErr error
	for _, change := range slices.Backward(done) {
		if change.old {
			err = restoreUpdateFile(root, stage, change.name)
		} else {
			err = removeUpdateFile(root, change.name)
		}
		rollbackErr = errors.Join(rollbackErr, err)
	}
	if rollbackErr != nil {
		return &incompleteUpdateRollback{fmt.Errorf("回滚更新失败，已保留备份 %s/%s/previous：%w", packageDir, stage, errors.Join(original, rollbackErr))}
	}
	if err := finishUpdateJournal(root, stage); err != nil {
		return &incompleteUpdateRollback{errors.Join(original, err)}
	}
	if errors.Is(original, windows.ERROR_SHARING_VIOLATION) || errors.Is(original, windows.ERROR_ACCESS_DENIED) {
		return fmt.Errorf("文件可能正在使用，请关闭占用文件的程序（例如 tosu）并检查安装目录权限后重试：%w", original)
	}
	return original
}
