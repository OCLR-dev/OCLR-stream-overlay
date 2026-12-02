#ifndef AppVersion
  #error AppVersion is required
#endif
#ifndef PackageDir
  #error PackageDir is required
#endif

[Setup]
AppId={{3F21CF6E-9408-4C59-812D-550853E8D1BC}
AppName=OCLR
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
UninstallDisplayIcon={app}\OCLR.exe
OutputBaseFilename=OCLR-Windows-x64-v{#AppVersion}-Setup
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
RestartApplications=no

[Files]
Source: "{#PackageDir}\*"; DestDir: "{app}"; Excludes: "\tosu\tosu.env"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#PackageDir}\tosu\tosu.env"; DestDir: "{app}\tosu"; Flags: onlyifdoesntexist uninsneveruninstall

[Icons]
Name: "{userprograms}\OCLR"; Filename: "{app}\OCLR.exe"; WorkingDir: "{app}"

[Run]
Filename: "{app}\OCLR.exe"; Description: "{cm:LaunchProgram,OCLR}"; WorkingDir: "{app}"; Flags: postinstall nowait skipifsilent
