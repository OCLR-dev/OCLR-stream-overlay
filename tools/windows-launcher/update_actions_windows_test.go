package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCloseInterruptsNetworkUpdate(t *testing.T) {
	a := &Launcher{ctx: context.Background()}
	if err := a.begin(); err != nil {
		t.Fatal(err)
	}
	defer a.end()
	err := a.withUpdateRequest(func(ctx context.Context) error {
		if !a.beforeClose(ctx) {
			t.Fatal("closed while an update request was still active")
		}
		return ctx.Err()
	})
	if !errors.Is(err, context.Canceled) || !a.closeAfterUpdate || a.cancelUpdateRequest != nil || a.quitAllowed {
		t.Fatal("close did not cancel the request and schedule the normal exit confirmation")
	}
}

func TestLocalUpdateIdentityMustMatchPackagedExecutable(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "app"), 0700); err != nil {
		t.Fatal(err)
	}
	build := strings.Repeat("1", 64)
	raw := fmt.Sprintf(`{"version":"0.4.9","architecture":"x64","build":"%s","label":"OCLR-Windows-x64","updateChannel":"preview"}`, build)
	path := filepath.Join(dir, filepath.FromSlash(updateMarker))
	if err := os.WriteFile(path, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(raw)))
	target, err := readPinnedUpdateTarget(dir, "OCLR.exe", build, digest)
	if err != nil || target.Channel != "preview" {
		t.Fatalf("packaged marker: %v (%v)", target, err)
	}
	if renamed, err := readPinnedUpdateTarget(dir, portableLauncherExe, build, digest); err != nil || renamed != target {
		t.Fatalf("renamed launcher must retain its update identity: %v (%v)", renamed, err)
	}
	if _, err := readPinnedUpdateTarget(dir, "Renamed.exe", build, digest); err == nil {
		t.Fatal("offered to replace a different launcher")
	}
	if err := os.WriteFile(path, []byte(strings.Replace(raw, "preview", "stable", 1)), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := readPinnedUpdateTarget(dir, "OCLR.exe", build, digest); err == nil {
		t.Fatal("edited metadata enabled another channel")
	}
}

func TestLauncherUpdateEligibility(t *testing.T) {
	for _, test := range []struct {
		channel       string
		online, local bool
	}{
		{"stable", true, false},
		{"preview", false, true},
		{"custom-match", false, true},
		{"custom-event", false, true},
		{"", false, false},
	} {
		a := &Launcher{installedUpdate: updateTarget{Channel: test.channel}}
		info := a.GetUpdateInfo()
		if info.Online != test.online || info.Local != test.local || info.LatestVersion != "" {
			t.Errorf("%q has unexpected update actions: %+v", test.channel, info)
		}
		if err := a.InstallUpdate(); err == nil {
			t.Fatal("accepted an online installation without a verified candidate")
		}
		if !test.online {
			if _, err := a.CheckForUpdate(); err == nil {
				t.Fatal("non-release package queried public releases")
			}
		}
		if !test.local {
			if err := a.InstallLocalUpdate(); err == nil {
				t.Fatal("unsupported package opened a local ZIP picker")
			}
		}
		if a.Snapshot().Busy {
			t.Fatal("rejected update blocked future actions")
		}
	}
}

func TestLauncherUpdateCompatibility(t *testing.T) {
	current := updateTarget{Version: "0.1.2", Channel: "custom-event", Package: "Autumn", Executable: "OCLR-Custom-Match.exe", TemplateHash: "a", BuildNumber: 8}
	for _, test := range []struct {
		name string
		edit func(*updateTarget)
		ok   bool
	}{
		{"new release", func(t *updateTarget) { t.Version = "0.1.10" }, true},
		{"same release newer CI", func(t *updateTarget) { t.BuildNumber = 9 }, true},
		{"same build", func(*updateTarget) {}, false},
		{"older CI", func(t *updateTarget) { t.BuildNumber = 7 }, false},
		{"unknown CI serial", func(t *updateTarget) { t.BuildNumber = 0 }, false},
		{"downgrade despite later CI", func(t *updateTarget) { t.Version = "0.1.1"; t.BuildNumber = 9 }, false},
		{"another event", func(t *updateTarget) { t.Package = "Spring"; t.BuildNumber = 9 }, false},
		{"another template", func(t *updateTarget) { t.TemplateHash = "b"; t.BuildNumber = 9 }, false},
		{"other executable", func(t *updateTarget) { t.Executable = "OCLR.exe"; t.BuildNumber = 9 }, false},
		{"generic custom", func(t *updateTarget) { t.Channel = "custom-match"; t.Version = "0.2.0" }, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			candidate := current
			test.edit(&candidate)
			if err := checkUpdateCompatibility(current, candidate); (err == nil) != test.ok {
				t.Errorf("candidate %+v: %v", candidate, err)
			}
		})
	}
	current.BuildNumber = 0
	next := current
	next.BuildNumber = 1
	if checkUpdateCompatibility(current, next) == nil {
		t.Fatal("cannot infer that a CI build follows a local build of the same version")
	}
	current.Channel = "stable"
	current.BuildNumber = 1
	next = current
	next.BuildNumber++
	if checkUpdateCompatibility(current, next) == nil {
		t.Fatal("stable updates require a newer release version")
	}
}

func TestLocalUpdateChecksumRequiresMatchingSidecar(t *testing.T) {
	archive := filepath.Join(t.TempDir(), "OCLR-preview.zip")
	if _, err := localUpdateChecksum(archive); err == nil {
		t.Fatal("accepted missing checksum")
	}
	hash := strings.Repeat("34ab", 16)
	for _, test := range []struct {
		text string
		ok   bool
	}{
		{strings.ToUpper(hash) + "  OCLR-preview.zip\r\n", true},
		{hash + "  unrelated.zip", false},
		{hash + "  ../OCLR-preview.zip", false},
		{hash + "  OCLR-preview.zip\n" + hash + "  OCLR-preview.zip", false},
		{hash[:63] + "z  OCLR-preview.zip", false},
		{strings.Repeat("a", 1100), false},
	} {
		if err := os.WriteFile(archive+".sha256", []byte(test.text), 0600); err != nil {
			t.Fatal(err)
		}
		got, err := localUpdateChecksum(archive)
		if (err == nil) != test.ok || (test.ok && got != hash) {
			t.Errorf("got %q, %v; expected valid=%v", got, err, test.ok)
		}
	}
}
