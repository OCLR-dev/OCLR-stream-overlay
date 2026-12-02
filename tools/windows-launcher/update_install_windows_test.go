package main

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func updateTestPackage(version string) map[string]string {
	return map[string]string{
		"OCLR.exe": "exe-" + version, "runtime/node.exe": "node",
		updateMarker:    fmt.Sprintf(`{"build":"%s","architecture":"x64","version":"%s","updateChannel":"stable","label":"OCLR-Windows-x64"}`, strings.Repeat("a", 64), version),
		"tosu/tosu.env": "default-" + version,
	}
}

func addTestChecksums(files map[string]string) {
	sums := map[string]string{}
	for name, data := range files {
		sums[name] = fmt.Sprintf("%x", sha256.Sum256([]byte(data)))
	}
	b, _ := json.Marshal(sums)
	files[updateManifest] = string(b)
}

func writeInstalledTestFiles(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, data := range files {
		target := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(target, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func writeTestUpdateZip(t *testing.T, files map[string]string) (string, string) {
	t.Helper()
	name := filepath.Join(t.TempDir(), "update.zip")
	f, err := os.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	z := zip.NewWriter(f)
	for member, data := range files {
		out, err := z.Create("OCLR-Windows-x64/" + member)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = out.Write([]byte(data)); err != nil {
			t.Fatal(err)
		}
	}
	if err := errors.Join(z.Close(), f.Close()); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	return name, fmt.Sprintf("%x", sha256.Sum256(b))
}

func TestPortableUpdatePreservesUserFilesAndRollsBackFailedLaunch(t *testing.T) {
	for _, fail := range []bool{false, true} {
		t.Run(fmt.Sprintf("relaunch-failed-%t", fail), func(t *testing.T) {
			root := t.TempDir()
			old := updateTestPackage("1.0.0")
			old["app/obsolete.js"] = "old"
			next := updateTestPackage("1.0.1")
			next["app/new.js"] = "new"
			addTestChecksums(old)
			addTestChecksums(next)
			writeInstalledTestFiles(t, root, old)
			kept := map[string]string{"OCLR-data/settings.json": "preferences", "OCLR-portable": "", "tosu/tosu.env": "SERVER_PORT=3009", "app/notes.txt": "notes"}
			writeInstalledTestFiles(t, root, kept)
			archive, sum := writeTestUpdateZip(t, next)
			target, err := readPortableUpdateTarget(archive)
			if err != nil {
				t.Fatal(err)
			}
			p, err := preparePortableUpdate(archive, root, target, sum)
			if err != nil {
				t.Fatal(err)
			}
			defer p.cleanup()
			restarted := false
			err = applyPortableFiles(root, p.stage, target.Executable, func() error {
				restarted = true
				if fail {
					return errors.New("failed to start replacement")
				}
				return nil
			})
			if !restarted || (err != nil) != fail {
				t.Fatalf("handoff=%t err=%v", restarted, err)
			}
			want, absent := next, "app/obsolete.js"
			if fail {
				want, absent = old, "app/new.js"
			}
			for name, data := range kept {
				want[name] = data
			}
			for name, data := range want {
				b, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(name)))
				if err != nil || string(b) != data {
					t.Fatalf("wrong contents %s %v", name, err)
				}
			}
			if _, err = os.Stat(filepath.Join(root, filepath.FromSlash(absent))); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("unexpected file %s: %v", absent, err)
			}
		})
	}
}

func TestUpdateRejectsUnexpectedFilesBeforeShutdown(t *testing.T) {
	for name, change := range map[string]func(map[string]string){
		"protected-user-data": func(files map[string]string) { files["OCLR-data/settings.json"] = "incoming" },
		"duplicate-name":      func(files map[string]string) { files["OCLR.EXE"] = "duplicate" },
		"wrong-manifest":      func(files map[string]string) { files["OCLR.exe"] = "damaged" },
		"unmanaged-collision": func(files map[string]string) {
			files["notes.txt"] = "packaged"
			delete(files, updateManifest)
			addTestChecksums(files)
		},
	} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			old := updateTestPackage("1.0.0")
			addTestChecksums(old)
			writeInstalledTestFiles(t, root, old)
			writeInstalledTestFiles(t, root, map[string]string{"notes.txt": "mine"})
			next := updateTestPackage("1.0.1")
			addTestChecksums(next)
			change(next)
			archive, sum := writeTestUpdateZip(t, next)
			target, err := readPortableUpdateTarget(archive)
			if err != nil {
				t.Fatal(err)
			}
			if p, err := preparePortableUpdate(archive, root, target, sum); err == nil {
				p.cleanup()
				t.Fatal("accepted incompatible archive")
			}
			matches, err := filepath.Glob(filepath.Join(root, ".oclr-update-*"))
			if err != nil || len(matches) != 0 {
				t.Fatalf("left staged update %v %v", matches, err)
			}
			b, err := os.ReadFile(filepath.Join(root, "notes.txt"))
			if err != nil || string(b) != "mine" {
				t.Fatal("changed user file")
			}
		})
	}
}

func TestUpdateHandoffRechecksConfirmedPayload(t *testing.T) {
	root := t.TempDir()
	old, next := updateTestPackage("1.0.0"), updateTestPackage("1.0.1")
	addTestChecksums(old)
	addTestChecksums(next)
	writeInstalledTestFiles(t, root, old)
	archive, sum := writeTestUpdateZip(t, next)
	target, err := readPortableUpdateTarget(archive)
	if err != nil {
		t.Fatal(err)
	}
	if p, err := preparePortableUpdate(archive, root, target, strings.Repeat("0", 64)); err == nil {
		p.cleanup()
		t.Fatal("accepted wrong ZIP checksum")
	}
	p, err := preparePortableUpdate(archive, root, target, sum)
	if err != nil {
		t.Fatal(err)
	}
	defer p.cleanup()
	files, err := os.OpenRoot(filepath.Join(root, p.stage, "files"))
	if err != nil {
		t.Fatal(err)
	}
	defer files.Close()
	if err := verifyStagedUpdate(files, p.manifestDigest); err != nil {
		t.Fatal(err)
	}
	if err := files.WriteFile("OCLR.exe", []byte("incomplete file"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := verifyStagedUpdate(files, p.manifestDigest); err == nil {
		t.Fatal("accepted a changed staged executable")
	}
}

func TestBuiltPortableUpdateArchive(t *testing.T) {
	archivePath := os.Getenv("OCLR_VERIFY_UPDATE_ZIP")
	if archivePath == "" {
		t.Skip("set OCLR_VERIFY_UPDATE_ZIP to verify a built Windows ZIP")
	}
	archive, err := zip.OpenReader(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	defer archive.Close()
	target, err := archiveUpdateTarget(&archive.Reader)
	if err != nil {
		t.Fatal(err)
	}
	update := &preparedUpdate{target: target}
	staging := t.TempDir()
	if err := update.stageFiles(staging, &archive.Reader); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(staging)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	legacyHash, err := updateFileHash(root, legacyPortableLauncherExe)
	if err != nil {
		t.Fatal(err)
	}
	renamedHash, err := updateFileHash(root, portableLauncherExe)
	if err != nil || renamedHash != legacyHash {
		t.Fatalf("new launcher and compatibility copy differ: %v", err)
	}
	if _, err := os.Stat(filepath.Join(staging, "使用说明.html")); err != nil {
		t.Fatal(err)
	}
}
