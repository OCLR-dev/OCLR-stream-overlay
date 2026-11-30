package main

import (
	"errors"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

type windowsVisualEffects struct {
	Animations   *bool `json:"animations"`
	Transparency *bool `json:"transparency"`
}

func (a *Launcher) GetWindowsVisualEffects() windowsVisualEffects {
	return windowsVisualEffects{
		Animations:   readWindowsAnimations(),
		Transparency: readWindowsTransparency(),
	}
}

func readWindowsAnimations() *bool {
	const spiGetClientAreaAnimation = 0x1042
	var setting int32
	if call(user, "SystemParametersInfoW", spiGetClientAreaAnimation, 0, uintptr(unsafe.Pointer(&setting)), 0) == 0 {
		return nil
	}
	enabled := setting != 0
	return &enabled
}

func readWindowsTransparency() *bool {
	key, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`, registry.QUERY_VALUE)
	if err != nil {
		return nil
	}
	defer key.Close()

	value, typ, err := key.GetIntegerValue("EnableTransparency")
	if err != nil || typ != registry.DWORD || value > 1 {
		return nil
	}
	enabled := value == 1
	return &enabled
}

func (a *Launcher) OpenWindowsVisualEffects() error {
	uri := "ms-settings:easeofaccess-visualeffects"
	if windows.RtlGetVersion().BuildNumber < 22000 {
		uri = "ms-settings:easeofaccess-display"
	}
	if err := windows.ShellExecute(0, windows.StringToUTF16Ptr("open"), windows.StringToUTF16Ptr(uri), nil, nil, windows.SW_SHOWNORMAL); err != nil {
		return errors.New("无法打开 Windows 设置，请手动前往「辅助功能 → 视觉效果」（Windows 10：轻松使用 → 显示）。")
	}
	return nil
}
