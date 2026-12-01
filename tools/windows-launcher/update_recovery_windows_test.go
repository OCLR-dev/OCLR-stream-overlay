package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"testing"
)

func recoveryFixture(t *testing.T) (*os.Root, string) {
	t.Helper()
	root, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	stage := ".oclr-update-" + strings.Repeat("A", 26)
	write := func(name, contents string) {
		t.Helper()
		if err := root.MkdirAll(path.Dir(name), 0700); err != nil {
			t.Fatal(err)
		}
		if err := root.WriteFile(name, []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	before := map[string]string{"OCLR.exe": "old-exe", updateMarker: "old-marker", "obsolete.txt": "old-unused"}
	after := map[string]string{"OCLR.exe": "new-exe", updateMarker: "new-marker", "added.txt": "new-file"}
	manifest := func(files map[string]string) string {
		sums := map[string]string{}
		for name, contents := range files {
			sums[name] = fmt.Sprintf("%x", sha256.Sum256([]byte(contents)))
		}
		b, err := json.Marshal(sums)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	before[updateManifest] = manifest(before)
	after[updateManifest] = manifest(after)
	for name, contents := range before {
		write(name, contents)
		write(path.Join(stage, "previous", name), contents)
	}
	for name, contents := range after {
		write(path.Join(stage, "files", name), contents)
	}
	changes := []updateChange{{"OCLR.exe", true, true}, {updateMarker, true, true}, {"obsolete.txt", true, false}, {"added.txt", false, true}, {updateManifest, true, true}}
	if err := beginUpdateJournal(root, stage, "OCLR.exe", changes); err != nil {
		t.Fatal(err)
	}
	// An interruption happened after the executable changed but before the marker did.
	write("OCLR.exe", after["OCLR.exe"])
	write("added.txt", after["added.txt"])
	write("user.txt", "user data")
	if err := root.Remove("obsolete.txt"); err != nil {
		t.Fatal(err)
	}
	return root, stage
}

func TestInterruptedUpdateRestoresOriginalFiles(t *testing.T) {
	root, stage := recoveryFixture(t)
	if err := restoreInterruptedUpdate(root, stage, "OCLR.exe"); err != nil {
		t.Fatal(err)
	}
	for name, expected := range map[string]string{"OCLR.exe": "old-exe", updateMarker: "old-marker", "obsolete.txt": "old-unused", "user.txt": "user data"} {
		raw, err := root.ReadFile(name)
		if err != nil || string(raw) != expected {
			t.Fatalf("%s: %q, %v", name, raw, err)
		}
	}
	for _, name := range []string{"added.txt", path.Join(stage, updateJournalFile)} {
		if _, err := root.Stat(name); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s: %v", name, err)
		}
	}
}

func TestInterruptedRecoveryCanResume(t *testing.T) {
	root, stage := recoveryFixture(t)
	// A previous recovery already restored the executable and removed a new
	// file. The immutable backups still permit the remaining work to finish.
	if err := restoreUpdateFile(root, stage, "OCLR.exe"); err != nil {
		t.Fatal(err)
	}
	if err := removeUpdateFile(root, "added.txt"); err != nil {
		t.Fatal(err)
	}
	if err := restoreInterruptedUpdate(root, stage, "OCLR.exe"); err != nil {
		t.Fatal(err)
	}
	if data, err := root.ReadFile("obsolete.txt"); err != nil || string(data) != "old-unused" {
		t.Fatalf("obsolete file = %q, %v", data, err)
	}
}

func TestInterruptedUpdateRefusesModifiedFileBeforeAnyWrite(t *testing.T) {
	root, stage := recoveryFixture(t)
	if err := root.WriteFile("added.txt", []byte("user edit"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := restoreInterruptedUpdate(root, stage, "OCLR.exe"); err == nil {
		t.Fatal("overwrote a file changed after interruption")
	}
	for name, want := range map[string]string{"added.txt": "user edit", "OCLR.exe": "new-exe"} {
		b, err := root.ReadFile(name)
		if err != nil || string(b) != want {
			t.Fatalf("%s %q %v", name, b, err)
		}
	}
	if _, err := os.Stat(filepath.Join(root.Name(), stage, updateJournalFile)); err != nil {
		t.Fatal(err)
	}
}
