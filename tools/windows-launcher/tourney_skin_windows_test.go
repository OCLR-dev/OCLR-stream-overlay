package main

import (
	"archive/zip"
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func makeSkinPackage(t *testing.T, files ...string) string {
	t.Helper()
	var data bytes.Buffer
	writer := zip.NewWriter(&data)
	for i := 0; i < len(files); i += 2 {
		out, err := writer.CreateHeader(&zip.FileHeader{Name: files[i], Method: zip.Store})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := out.Write([]byte(files[i+1])); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "User.osk")
	if err := os.WriteFile(path, data.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestInstallTourneySkinUsesSelectedClientAndPreservesCustomFiles(t *testing.T) {
	archive := makeSkinPackage(t, "skin.ini", "shipped", "round/hit.ogg", "sound", "empty.wav", "")
	before := storage
	t.Cleanup(func() { storage = before })
	storage.packageDir = filepath.Dir(archive)
	dir, stable := t.TempDir(), t.TempDir()
	client := newLauncher(&diagnostics{})
	client.state.OsuStablePath = filepath.Join(stable, "osu!.exe")
	if err := os.WriteFile(client.state.OsuStablePath, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := client.InstallTourneySkin(); err == nil {
		t.Fatal("installation needs a selected Tourney client")
	}
	client.state.OsuPath = client.state.OsuStablePath
	if err := client.InstallTourneySkin(); err == nil {
		t.Fatal("installation accepted the configured Stable client")
	}
	client.state.OsuPath = filepath.Join(dir, "osu!.exe")
	if err := os.WriteFile(client.state.OsuPath, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := client.InstallTourneySkin(); err != nil {
		t.Fatal(err)
	}
	user := filepath.Join(dir, "Skins", "User")
	resolved, err := resolveOsuExecutable(client.state.OsuPath)
	if err != nil || !strings.Contains(client.Snapshot().Notice, filepath.Join(filepath.Dir(resolved), "Skins", "User")) {
		t.Fatal("notice did not identify installation directory", client.Snapshot().Notice, err)
	}
	assertFile := func(name, want string) {
		t.Helper()
		got, err := os.ReadFile(filepath.Join(user, name))
		if err != nil || string(got) != want {
			t.Fatalf("%s = %q, %v; want %q", name, got, err, want)
		}
	}
	assertFile("skin.ini", "shipped")
	assertFile("round/hit.ogg", "sound")
	assertFile("empty.wav", "")
	if _, err := os.Stat(filepath.Join(stable, "Skins")); !os.IsNotExist(err) {
		t.Fatal("Stable installation changed", err)
	}
	for name, content := range map[string]string{"skin.ini": "old", "round/custom.txt": "mine"} {
		if err := os.WriteFile(filepath.Join(user, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, accept := range []bool{false, true, true} {
		installed, err := installTourneySkin(dir, archive, func(_, body string) bool {
			if !strings.Contains(body, user) {
				t.Error("confirmation did not identify destination")
			}
			return accept
		})
		if err != nil || installed != accept {
			t.Fatal(installed, err)
		}
		if accept {
			assertFile("skin.ini", "shipped")
		} else {
			assertFile("skin.ini", "old")
		}
		assertFile("round/custom.txt", "mine")
	}
}

func TestInvalidTourneySkinLeavesInstalledSkinIntact(t *testing.T) {
	dir := t.TempDir()
	user := filepath.Join(dir, "Skins", "User")
	if err := os.MkdirAll(user, 0700); err != nil {
		t.Fatal(err)
	}
	original := filepath.Join(user, "skin.ini")
	if err := os.WriteFile(original, []byte("previous"), 0600); err != nil {
		t.Fatal(err)
	}
	damaged := makeSkinPackage(t, "skin.ini", "synthetic-content")
	data, err := os.ReadFile(damaged)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(damaged, bytes.Replace(data, []byte("synthetic-content"), []byte("synthetic-damaged"), 1), 0600); err != nil {
		t.Fatal(err)
	}
	for _, archive := range []string{
		damaged, filepath.Join(dir, "missing.osk"), makeSkinPackage(t, "User/skin.ini", "nested"),
		makeSkinPackage(t, "skin.ini", "new", "../outside.txt", "invalid"),
		makeSkinPackage(t, "skin.ini", "new", "SKIN.INI", "conflicting"),
	} {
		if installed, err := installTourneySkin(dir, archive, func(string, string) bool { return true }); installed || err == nil {
			t.Fatal("invalid skin installed", archive)
		}
		if got, err := os.ReadFile(original); err != nil || string(got) != "previous" {
			t.Fatal("failed installation damaged the previous skin", err)
		}
	}
}

func TestTourneySkinRejectsLinkedDirectories(t *testing.T) {
	archive := makeSkinPackage(t, "skin.ini", "new")
	for _, link := range []string{"Skins", `Skins\User`, `Skins\User\custom`} {
		t.Run(link, func(t *testing.T) {
			base := t.TempDir()
			dir, outside := filepath.Join(base, "Tourney"), filepath.Join(base, "outside")
			if err := os.Mkdir(outside, 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.MkdirAll(filepath.Join(dir, filepath.Dir(link)), 0700); err != nil {
				t.Fatal(err)
			}
			cmd := exec.Command("cmd.exe", "/d", "/c", "mklink", "/J", filepath.Join("Tourney", link), "outside")
			cmd.Dir = base
			if out, err := cmd.CombinedOutput(); err != nil {
				if linkErr := os.Symlink(outside, filepath.Join(dir, link)); linkErr != nil {
					if errors.Is(linkErr, syscall.ERROR_PRIVILEGE_NOT_HELD) || errors.Is(linkErr, syscall.ERROR_ACCESS_DENIED) {
						t.Skipf("test environment disallows junctions and symbolic links: %v", linkErr)
					}
					t.Fatalf("create test links: %s, %v, %v", out, err, linkErr)
				}
			}
			if ok, err := installTourneySkin(dir, archive, func(string, string) bool { return true }); ok || err == nil {
				t.Fatal("accepted a junction")
			}
			if entries, err := os.ReadDir(outside); err != nil || len(entries) != 0 {
				t.Fatal("changed junction target", err)
			}
		})
	}
}
