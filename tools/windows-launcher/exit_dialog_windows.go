package main

import (
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	exitDialogTitle = "退出 OCLR"

	whCBT        = 5
	hcbtActivate = 5
	wmSetIcon    = 0x0080
	iconSmall    = 0
	imageIcon    = 1
	lrShared     = 0x8000
	smCXSMIcon   = 49
	smCYSMIcon   = 50

	launcherIconResource = 3 // RT_GROUP_ICON in assets/winres.json, also used by Wails.
)

// Register one callback for the process. Go keeps each callback it creates alive.
var exitDialogHook = syscall.NewCallback(func(code int32, window, event uintptr) uintptr {
	if code == hcbtActivate && isExitDialog(window) {
		if icon := loadExitDialogIcon(); icon != 0 {
			call(user, "SendMessageW", window, wmSetIcon, iconSmall, icon)
		}
	}
	return call(user, "CallNextHookEx", 0, uintptr(code), window, event)
})

func isExitDialog(window uintptr) bool {
	var text [64]uint16
	length := uintptr(len(text))
	if call(user, "GetClassNameW", window, uintptr(unsafe.Pointer(&text[0])), length) == 0 || syscall.UTF16ToString(text[:]) != "#32770" {
		return false
	}
	return call(user, "GetWindowTextW", window, uintptr(unsafe.Pointer(&text[0])), length) != 0 && syscall.UTF16ToString(text[:]) == exitDialogTitle
}

func loadExitDialogIcon() uintptr {
	instance := call(kernel, "GetModuleHandleW", 0)
	if instance == 0 {
		return 0
	}
	width := call(user, "GetSystemMetrics", smCXSMIcon)
	height := call(user, "GetSystemMetrics", smCYSMIcon)
	return call(user, "LoadImageW", instance, launcherIconResource, imageIcon, width, height, lrShared)
}

func withExitDialogIcon(show func() bool) bool {
	// Wails calls MessageBoxW synchronously on the calling thread.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hook := call(user, "SetWindowsHookExW", whCBT, exitDialogHook, 0, uintptr(windows.GetCurrentThreadId()))
	if hook != 0 {
		defer call(user, "UnhookWindowsHookEx", hook)
	}
	return show()
}
