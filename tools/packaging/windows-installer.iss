#ifndef AppVersion
  #error AppVersion is required
#endif
#ifndef PackageDir
  #error PackageDir is required
#endif

[Setup]
AppId={{3F21CF6E-9408-4C59-812D-550853E8D1BC}
AppName=OCLR Stream
AppVersion={#AppVersion}
AppPublisher=OCLR-dev
AppPublisherURL=https://oclr.org/
DefaultDirName={localappdata}\Programs\OCLR
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
SetupIconFile=..\windows-launcher\assets\oclr-stream.ico
UninstallDisplayIcon={app}\OCLR Stream.exe
OutputBaseFilename=OCLR-Windows-x64-v{#AppVersion}-Setup
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
RestartApplications=no

[Files]
Source: "{#PackageDir}\*"; DestDir: "{app}"; Excludes: "\tosu\tosu.env,\OCLR.exe"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#PackageDir}\OCLR.exe"; DestDir: "{app}"; Attribs: hidden; Flags: ignoreversion
Source: "{#PackageDir}\tosu\tosu.env"; DestDir: "{app}\tosu"; Flags: onlyifdoesntexist uninsneveruninstall

[Icons]
Name: "{userprograms}\OCLR Stream"; Filename: "{app}\OCLR Stream.exe"; WorkingDir: "{app}"

[Run]
Filename: "{app}\OCLR Stream.exe"; Description: "{cm:LaunchProgram,OCLR Stream}"; WorkingDir: "{app}"; Flags: postinstall nowait skipifsilent

[InstallDelete]
Type: files; Name: "{userprograms}\OCLR.lnk"; Check: ReplacingOCLRShortcut

[Code]
function ReplacingOCLRShortcut: Boolean;
var
  OldDirectory: String;
begin
  Result := RegQueryStringValue(HKCU,
    'Software\Microsoft\Windows\CurrentVersion\Uninstall\{3F21CF6E-9408-4C59-812D-550853E8D1BC}_is1',
    'Inno Setup: App Path', OldDirectory) and
    (CompareText(RemoveBackslashUnlessRoot(OldDirectory), RemoveBackslashUnlessRoot(WizardDirValue)) = 0);
end;
