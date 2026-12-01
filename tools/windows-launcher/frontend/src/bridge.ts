export interface LauncherState {
  status: string; notice: string; port: string; address: string; build: string; busy: boolean; servicePID: number;
  tosuPath: string; osuPath: string; osuStablePath: string; tosuStatus: string; tosuPort: string; canStartTosu: boolean;
  portableStorage: boolean; storagePath: string;
}
export interface WindowsVisualEffects {
  animations: boolean | null;
  transparency: boolean | null;
}
export interface OverlayRendering {
  highResolution: boolean;
  applied: boolean;
  error: string;
}
interface Launcher {
  Snapshot(): Promise<LauncherState>;
  GetWindowsVisualEffects(): Promise<WindowsVisualEffects>;
  OpenWindowsVisualEffects(): Promise<void>;
  GetOverlayRendering(): Promise<OverlayRendering>;
  SetOverlayRendering(highResolution: boolean): Promise<OverlayRendering>;
  Restart(port: string): Promise<void>;
  ChangeStorage(enabled: boolean): Promise<boolean>;
  ChooseTool(kind: 'tosu' | 'osu' | 'osu-stable'): Promise<void>;
  StartTosu(): Promise<void>;
  StartOsuStable(): Promise<void>;
  InstallTourneySkin(): Promise<void>;
  Tourney(launch: boolean): Promise<void>;
  OpenBrowser(destination: string, edition: string): Promise<void>;
  CopyAddresses(all: boolean): Promise<void>;
  LogPreview(): Promise<string>;
  OpenLog(): Promise<void>;
  OpenProject(): Promise<void>;
  Quit(): Promise<void>;
}
declare global { interface Window { go: { main: { Launcher: Launcher } } } }
export const launcher = (): Launcher => window.go.main.Launcher;
