package main

import (
	"runtime"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	whCBT        = 5
	hcbtActivate = 5
	wmSetIcon    = 0x0080
	wmNCDestroy  = 0x0082
	gwlpWndProc  = ^uintptr(3) // GWLP_WNDPROC = -4
	iconSmall    = 0
	iconBig      = 1
	imageIcon    = 1
	lrShared     = 0x8000
	smCXIcon     = 11
	smCYIcon     = 12
	smCXSMIcon   = 49
	smCYSMIcon   = 50

	launcherIconResource = 3 // RT_GROUP_ICON in assets/winres.json, also used by Wails.
)

// Register one callback for the process. Go keeps each callback it creates alive.
var dialogIconHook = syscall.NewCallback(func(code int32, window, event uintptr) uintptr {
	if code == hcbtActivate && isNativeDialog(window) {
		applyDialogIcons(window)
	}
	return call(user, "CallNextHookEx", 0, uintptr(code), window, event)
})

type dialogIconState struct {
	windowProc     uintptr
	requestedIcons [2]uintptr
}

// Each window is subclassed and receives messages on its own UI thread.
var activeDialogs sync.Map // HWND -> *dialogIconState
var dialogIconWndProc uintptr

func init() {
	dialogIconWndProc = syscall.NewCallback(dialogIconMessage)
}

func dialogIconMessage(window, message, wParam, lParam uintptr) uintptr {
	value, ok := activeDialogs.Load(window)
	if !ok {
		return call(user, "DefWindowProcW", window, message, wParam, lParam)
	}
	state := value.(*dialogIconState)
	if message == wmSetIcon && wParam <= iconBig {
		// The Shell replaces its file picker's caption icon after activation.
		// Keep the launcher icon displayed, but return the Shell's previous
		// handle on each swap so the caller can restore or free its own icon.
		previous := state.requestedIcons[wParam]
		state.requestedIcons[wParam] = lParam
		return previous
	}
	if message == wmNCDestroy {
		if call(user, "GetWindowLongPtrW", window, gwlpWndProc) == dialogIconWndProc {
			call(user, "SetWindowLongPtrW", window, gwlpWndProc, state.windowProc)
		}
		defer activeDialogs.Delete(window)
	}
	return call(user, "CallWindowProcW", state.windowProc, window, message, wParam, lParam)
}

func isNativeDialog(window uintptr) bool {
	if call(user, "GetWindowThreadProcessId", window, 0) != uintptr(windows.GetCurrentThreadId()) {
		return false
	}
	var class [32]uint16
	return call(user, "GetClassNameW", window, uintptr(unsafe.Pointer(&class[0])), uintptr(len(class))) != 0 &&
		syscall.UTF16ToString(class[:]) == "#32770"
}

func applyDialogIcons(window uintptr) {
	if _, installed := activeDialogs.Load(window); installed {
		return
	}
	instance := call(kernel, "GetModuleHandleW", 0)
	if instance == 0 {
		return
	}
	loadIcon := func(cx, cy uintptr) uintptr {
		return call(user, "LoadImageW", instance, launcherIconResource, imageIcon,
			call(user, "GetSystemMetrics", cx), call(user, "GetSystemMetrics", cy), lrShared)
	}
	big, small := loadIcon(smCXIcon, smCYIcon), loadIcon(smCXSMIcon, smCYSMIcon)
	if big == 0 || small == 0 {
		return
	}
	state := &dialogIconState{}
	state.requestedIcons[iconBig] = call(user, "SendMessageW", window, wmSetIcon, iconBig, big)
	state.requestedIcons[iconSmall] = call(user, "SendMessageW", window, wmSetIcon, iconSmall, small)
	state.windowProc = call(user, "GetWindowLongPtrW", window, gwlpWndProc)
	if state.windowProc == 0 {
		return
	}
	activeDialogs.Store(window, state)
	if call(user, "SetWindowLongPtrW", window, gwlpWndProc, dialogIconWndProc) == 0 {
		activeDialogs.Delete(window)
	}
}

// The hook belongs to the thread that displays the dialog. Wails shows file
// pickers and WebView2 setup on the GUI thread, but confirmations on the caller.
func startDialogIcons() func() {
	runtime.LockOSThread()
	hook := call(user, "SetWindowsHookExW", whCBT, dialogIconHook, 0, uintptr(windows.GetCurrentThreadId()))
	return func() {
		if hook != 0 {
			call(user, "UnhookWindowsHookEx", hook)
		}
		runtime.UnlockOSThread()
	}
}
