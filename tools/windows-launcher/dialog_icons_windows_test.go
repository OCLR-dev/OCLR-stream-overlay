//go:build production

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"testing/fstest"
	"time"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	winopts "github.com/wailsapp/wails/v2/pkg/options/windows"
	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/sys/windows"
)

func TestNativeDialogCaptionIcons(t *testing.T) {
	// A modal or WebView startup failure must never leave CI waiting for input.
	const helper = "OCLR_TEST_NATIVE_DIALOG_ICONS"
	dir := os.Getenv(helper)
	if dir == "" {
		dir = t.TempDir()
		t.Cleanup(func() {
			// Chromium can briefly keep its network cache open after Wails exits.
			deadline := time.Now().Add(10 * time.Second)
			for {
				err := os.RemoveAll(dir)
				if err == nil {
					return
				}
				if time.Now().After(deadline) {
					t.Errorf("remove dialog fixture: %v", err)
					return
				}
				time.Sleep(100 * time.Millisecond)
			}
		})
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestNativeDialogCaptionIcons$", "-test.v")
		cmd.Env = append(os.Environ(), helper+"="+dir)
		cmd.WaitDelay = 2 * time.Second
		output, err := cmd.CombinedOutput()
		t.Logf("%s", output)
		if err != nil {
			t.Fatalf("native dialog helper: %v", err)
		}
		return
	}

	t.Run("StartupError", func(t *testing.T) {
		checkDialog(t, "", 0, 1, func() error { message("Synthetic launcher error"); return nil })
	})
	app := newLauncher(&diagnostics{})
	t.Setenv("LOCALAPPDATA", dir)
	app.state.OsuPath = filepath.Join(dir, "osu!.exe")
	if err := os.WriteFile(app.state.OsuPath, nil, 0600); err != nil {
		t.Fatal(err)
	}
	userDir := filepath.Join(dir, "Skins", "User")
	if err := os.MkdirAll(userDir, 0700); err != nil {
		t.Fatal(err)
	}
	storage.packageDir = filepath.Dir(makeSkinPackage(t, "skin.ini", "fixture"))

	// Wails normally initializes COM on the main OS thread. Go runs tests on a
	// different goroutine, so initialize its STA before starting the real UI.
	defer startDialogIcons()()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil && err != syscall.Errno(1) {
		t.Fatal(err)
	}
	defer windows.CoUninitialize()
	ready := make(chan struct{})
	err := wails.Run(&options.App{
		Title: "OCLR dialog verification", Width: 480, Height: 320,
		Windows: &winopts.Options{WebviewUserDataPath: filepath.Join(dir, "WebView2")},
		AssetServer: &assetserver.Options{Assets: fstest.MapFS{
			"index.html": {Data: []byte("<!doctype html><title>OCLR</title>")},
		}},
		OnDomReady: func(ctx context.Context) {
			defer wruntime.Quit(ctx)
			close(ready)
			app.ctx = ctx
			t.Run("UpdateTourneySkin", func(t *testing.T) {
				checkDialog(t, "更新 Tourney Skin", 7, 7, app.InstallTourneySkin) // IDNO
				if _, err := os.Stat(filepath.Join(userDir, "skin.ini")); !os.IsNotExist(err) {
					t.Fatalf("cancelled installation wrote skin.ini: %v", err)
				}
			})
			// Keep the service running only in launcher state; no child process
			// or live broadcast is needed to reach the restart and exit prompts.
			app.service = &backend{done: make(chan struct{})}
			for _, dialog := range []struct {
				title string
				show  func() error
			}{
				{"重新启动服务", func() error { return app.Restart("3100") }},
				{"切换资料存储位置", func() error { _, err := app.ChangeStorage(true); return err }},
				{"打开 tosu", func() error {
					_, err := allowTosuStart("", func(string) processStatus { return processStopped },
						func() processStatus { return processStopped }, app.confirm)
					return err
				}},
				{"退出 OCLR", func() error { app.beforeClose(ctx); return nil }},
			} {
				t.Run(dialog.title, func(t *testing.T) { checkDialog(t, dialog.title, 7, 7, dialog.show) })
			}
			app.service = nil
			t.Run("选择 OCLR 更新包", func(t *testing.T) {
				app.installedUpdate = updateTarget{Channel: "preview", Version: "0.4.0"}
				checkDialog(t, "选择 OCLR 更新包", 2, 0, app.InstallLocalUpdate)
				if app.closing || app.Snapshot().Busy {
					t.Fatal("cancelled update left the launcher busy or closing")
				}
			})
			for tool, title := range map[string]string{
				"tosu": "选择 tosu.exe", "osu": "选择比赛用 osu!Tourney 的 osu!.exe", "osu-stable": "选择 Showcase 用 osu!Stable 的 osu!.exe",
			} {
				t.Run(tool, func(t *testing.T) {
					before := app.Snapshot()
					checkDialog(t, title, 2, 0, func() error { return app.ChooseTool(tool) }) // IDCANCEL
					after := app.Snapshot()
					if before.TosuPath != after.TosuPath || before.OsuPath != after.OsuPath || before.OsuStablePath != after.OsuStablePath {
						t.Fatal("cancelled picker changed tool paths")
					}
				})
			}
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-ready:
	default:
		t.Fatal("Wails exited before testing the launcher dialogs")
	}
}

func checkDialog(t *testing.T, title string, button, defaultButton uintptr, show func() error) {
	t.Helper()
	done := make(chan error, 1)
	go func() { done <- show() }()
	var titlePtr, window uintptr
	if title != "" {
		titlePtr = ptr(title)
	}
	deadline := time.Now().Add(10 * time.Second)
	for window == 0 && time.Now().Before(deadline) {
		select {
		case err := <-done:
			t.Fatalf("dialog %q returned before inspection: %v", title, err)
		default:
		}
		for hwnd := uintptr(0); ; {
			hwnd = call(user, "FindWindowExW", 0, hwnd, ptr("#32770"), titlePtr)
			if hwnd == 0 {
				break
			}
			var pid uint32
			_, _ = windows.GetWindowThreadProcessId(windows.HWND(hwnd), &pid)
			if pid == uint32(os.Getpid()) && call(user, "IsWindowVisible", hwnd) != 0 &&
				(button == 0 || call(user, "GetDlgItem", hwnd, button) != 0) {
				window = hwnd
				break
			}
		}
		if window == 0 {
			time.Sleep(15 * time.Millisecond)
		}
	}
	if window == 0 {
		t.Fatalf("dialog %q did not open", title)
	}
	instance := call(kernel, "GetModuleHandleW", 0)
	for _, icon := range []struct{ kind, cx, cy uintptr }{{0, 49, 50}, {1, 11, 12}} {
		want := call(user, "LoadImageW", instance, 3 /* launcher .syso group icon */, 1, /* IMAGE_ICON */
			call(user, "GetSystemMetrics", icon.cx), call(user, "GetSystemMetrics", icon.cy), 0x8000 /* LR_SHARED */)
		got := call(user, "SendMessageW", window, 0x007f /* WM_GETICON */, icon.kind, 0)
		if want == 0 || got != want {
			t.Errorf("WM_GETICON(%d) = %#x, want embedded launcher icon %#x", icon.kind, got, want)
		}
		if button == 2 && icon.kind == 0 {
			// Shell versions can replace the small caption icon after activation.
			// Exercise that update regardless of when the folder view finishes loading.
			shellIcon := call(user, "LoadIconW", 0, 32512 /* IDI_APPLICATION */)
			call(user, "SendMessageW", window, 0x0080 /* WM_SETICON */, icon.kind, shellIcon)
			if got := call(user, "SendMessageW", window, 0x007f, icon.kind, 0); got != want {
				t.Errorf("picker changed its caption to %#x after a Shell icon update, want %#x", got, want)
			}
		}
	}
	if defaultButton != 0 {
		if id := call(user, "SendMessageW", window, 0x0400 /* DM_GETDEFID */, 0, 0) & 0xffff; id != defaultButton {
			t.Errorf("default button is %d, want %d", id, defaultButton)
		}
	}
	if button == 0 {
		call(user, "PostMessageW", window, 0x0010 /* WM_CLOSE */, 0, 0)
	} else {
		call(user, "PostMessageW", window, 0x0111 /* WM_COMMAND */, button, call(user, "GetDlgItem", window, button))
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("dialog %q did not dismiss", title)
	}
}
