param(
    [Parameter(Mandatory)][string]$PackageDirectory,
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$package = (Resolve-Path -LiteralPath $PackageDirectory).Path
$output = (Resolve-Path -LiteralPath $OutputDirectory).Path
$compilerInstaller = Join-Path $env:RUNNER_TEMP 'inno-setup-6.5.4.exe'
$compilerDirectory = Join-Path $env:RUNNER_TEMP 'oclr-inno-setup'
Invoke-WebRequest -Uri 'https://github.com/jrsoftware/issrc/releases/download/is-6_5_4/innosetup-6.5.4.exe' -OutFile $compilerInstaller
if ((Get-FileHash -LiteralPath $compilerInstaller).Hash -ne 'fa73bf47a4da250d185d07561c2bfda387e5e20db77e4570004cf6a133cc10b1') {
    throw 'Inno Setup download checksum mismatch'
}

function Invoke-InstallerProcess([string]$Path, [string]$Arguments) {
    $process = Start-Process -FilePath $Path -ArgumentList $Arguments -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) {
        throw "Installer process exited with code $($process.ExitCode): $Path"
    }
}

$silent = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART'
Invoke-InstallerProcess $compilerInstaller "$silent /CURRENTUSER /DIR=`"$compilerDirectory`""
$compiler = Join-Path $compilerDirectory 'ISCC.exe'
& $compiler '/Qp' "/O$output" "/DAppVersion=$Version" "/DPackageDir=$package" (Join-Path $PSScriptRoot 'windows-installer.iss')
if ($LASTEXITCODE -ne 0) { throw "Inno Setup compilation failed ($LASTEXITCODE)" }

$setup = Join-Path $output "OCLR-Windows-x64-v$Version-Setup.exe"
$installDirectory = Join-Path $env:RUNNER_TEMP 'oclr-installer-check'
Invoke-InstallerProcess $setup "$silent /DIR=`"$installDirectory`""
try {
    $manifest = Get-Content -Raw -LiteralPath (Join-Path $package 'SHA256SUMS.json') | ConvertFrom-Json -AsHashtable
    foreach ($file in $manifest.Keys) {
        $path = Join-Path $installDirectory $file
        if ((Get-FileHash -LiteralPath $path).Hash -ne $manifest[$file]) {
            throw "Installed file checksum mismatch: $file"
        }
    }
    $startMenu = [Environment]::GetFolderPath('Programs')
    $shortcutPath = Join-Path $startMenu 'OCLR Stream.lnk'
    if (-not (Test-Path -LiteralPath $shortcutPath)) { throw 'OCLR Stream Start menu shortcut was not created' }
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
    if ($shortcut.TargetPath -ne (Join-Path $installDirectory 'OCLR Stream.exe')) {
        throw 'OCLR Stream Start menu shortcut targets the wrong executable'
    }
    $data = Join-Path $installDirectory 'OCLR-data'
    New-Item -ItemType Directory -Path $data | Out-Null
    $sentinel = Join-Path $data 'installer-test.txt'
    Set-Content -LiteralPath $sentinel -Value 'match data'
} finally {
    $uninstaller = Get-ChildItem -LiteralPath $installDirectory -Filter 'unins*.exe' | Select-Object -First 1
    Invoke-InstallerProcess $uninstaller.FullName $silent
}
if ((Test-Path -LiteralPath (Join-Path $installDirectory 'OCLR Stream.exe')) -or
    (Test-Path -LiteralPath (Join-Path $installDirectory 'OCLR.exe')) -or
    (Test-Path -LiteralPath $shortcutPath) -or
    (Get-Content -Raw -LiteralPath $sentinel).Trim() -ne 'match data') {
    throw 'Uninstall did not remove the launcher and preserve match data'
}
