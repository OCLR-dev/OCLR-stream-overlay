package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTournamentConfigUsesLocalAcronym(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "tournament.cfg")
	backup := path + ".oclr.bak"
	read := func(path string) string {
		t.Helper()
		content, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return string(content)
	}
	want := "TeamSize = 4\r\nHeight = 1080\r\nacronym = OCLR S12\r\nprivateserver = \r\n" +
		"BufferTotalTime = 3000\r\nBufferDangerTime = 1000\r\nBufferTimeoutTime = 20000\r\n" +
		"ClientNameSize = 56\r\nContactTime = 10000\r\nRankingChatDelay = 15000\r\nStartupDelay = 0\r\nAspect = 2\r\n"
	if err := writeTournamentConfig(dir, "OCLR S12", 4); err != nil {
		t.Fatal(err)
	}
	if got := read(path); got != want {
		t.Fatalf("unexpected tournament.cfg: %q", got)
	}
	for _, acronym := range []string{"", "s13\r\nTeamSize = 1", "s=13", strings.Repeat("a", 81)} {
		if err := writeTournamentConfig(dir, acronym, 4); err == nil {
			t.Fatalf("accepted invalid acronym %q", acronym)
		}
	}
	for _, invalidSize := range []int{-1, 5} {
		if err := writeTournamentConfig(dir, "OCLR S12", invalidSize); err == nil {
			t.Fatalf("accepted invalid teamSize %d", invalidSize)
		}
	}
	if got := read(path); got != want {
		t.Fatalf("invalid acronym changed tournament.cfg: %q", got)
	}
	for i := 0; i < 2; i++ {
		if err := writeTournamentConfig(dir, "社群杯 S13!", 2); err != nil {
			t.Fatal(err)
		}
		want2v2 := strings.Replace(strings.Replace(want, "TeamSize = 4", "TeamSize = 2", 1), "OCLR S12", "社群杯 S13!", 1)
		if got := read(path); got != want2v2 {
			t.Fatalf("changed acronym/teamSize did not update the config: %q", got)
		}
		if got := read(backup); got != want {
			t.Fatalf("previous config was not preserved: %q", got)
		}
	}
}

func TestTourneyActionsDoNotNeedLiveService(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, osuExecutableName)
	if err := os.WriteFile(exe, []byte("not a Windows executable"), 0600); err != nil {
		t.Fatal(err)
	}
	a := &Launcher{state: launcherState{OsuPath: exe, Status: "stopped"}}
	if err := a.StartTourney(); err == nil || !strings.Contains(err.Error(), "生成比赛配置") {
		t.Fatalf("opening without a config should explain how to create one, got %v", err)
	}
	const acronym = "Community Cup"
	if err := a.GenerateTourneyConfig("  "+acronym+" ", 3); err != nil {
		t.Fatalf("generation with no service or authorization: %v", err)
	}
	config := filepath.Join(dir, tournamentConfig)
	generated, err := os.ReadFile(config)
	if err != nil || !strings.Contains(string(generated), "acronym = "+acronym+"\r\n") || !strings.Contains(string(generated), "TeamSize = 3\r\n") {
		t.Fatalf("missing locally supplied acronym or teamSize: %q, %v", generated, err)
	}
	// The fixture cannot be started. Reaching cmd.Start still proves that the
	// existing configuration was accepted before the OS rejected the fixture.
	custom := []byte("TeamSize = 2\r\nacronym = Existing Cup\r\n")
	if err := os.WriteFile(config, custom, 0600); err != nil {
		t.Fatal(err)
	}
	if err := a.StartTourney(); err == nil || err.Error() != "无法启动 osu!Tourney，请检查所选程序。" {
		t.Fatalf("expected to reach local process launch, got %v", err)
	}
	after, err := os.ReadFile(config)
	if err != nil || string(after) != string(custom) {
		t.Fatalf("opening Tourney altered the existing configuration: %q, %v", after, err)
	}
}
