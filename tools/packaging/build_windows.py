"""Build a Windows x64 ZIP with the embedded Wails launcher and Node service."""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import urllib.request
import zipfile
from bundle_tosu import bundle_tosu
from render_windows_guide import write_windows_guide
from tourney_skin import SKIN_SOURCE, write_tourney_skin

ROOT = Path(__file__).resolve().parents[2]
NODE_VERSION = '22.23.4'
NODE_SHA256 = 'cbc74b5e0982c9dbb41525fd8fb5dcd32fbee237863f7829072f4639a1ce5f20'
NODE_URL = f'https://nodejs.org/dist/v{NODE_VERSION}/node-v{NODE_VERSION}-win-x64.zip'
LAZER_VERSION = '0.6.1-20260729-main.0'
LAZER_SHA256 = 'c26a3c2d1fa8854152ca69b239a7c8c29370f910e2a36e897e3958db2a2076ce'
CUSTOM_PACKAGE_NAME = 'Tourney-Overlay-Windows-x64'
CUSTOM_EXECUTABLE = 'Tourney-Overlay.exe'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def update_metadata(version, build_number, label, *, stable=False, custom=False, config=None):
    if build_number < 0:
        raise ValueError('Build number must be nonnegative')
    if stable and not version:
        raise ValueError('Stable packages require a release version')
    channel = 'stable' if stable else 'preview'
    if custom:
        if stable:
            raise ValueError('Custom-Match packages cannot use the stable release channel')
        channel = 'custom-match' if label == CUSTOM_PACKAGE_NAME and config is None else 'custom-event'
    metadata = {'version': version or '', 'buildNumber': build_number, 'updateChannel': channel, 'label': label}
    if config is not None:
        canonical = json.dumps(config, sort_keys=True, separators=(',', ':'), ensure_ascii=False)
        metadata['templateHash'] = hashlib.sha256(canonical.encode('utf-8')).hexdigest()
    return metadata


def write_package_zip(stage, version=None):
    suffix = f'-v{version}' if version else ''
    result = stage.parent / f'{stage.name}{suffix}.zip'
    with zipfile.ZipFile(result, 'w', zipfile.ZIP_DEFLATED) as target:
        for path in sorted(stage.rglob('*')):
            if path.is_file():
                target.write(path, path.relative_to(stage.parent))
    checksum = sha(result)
    result.with_suffix('.zip.sha256').write_text(f'{checksum}  {result.name}\n', encoding='ascii', newline='\n')
    return result, checksum


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--node-archive', type=Path)
    parser.add_argument('--go', default='go')
    parser.add_argument('--version', help='Portable version used by the updater and ZIP filename')
    parser.add_argument('--build-number', type=int, default=0, help='CI run number to order builds of the same version')
    parser.add_argument('--stable-release', action='store_true', help='Mark an official versioned Windows release')
    parser.add_argument('--custom-match', action='store_true', help='Build a Custom-Match package for any event')
    parser.add_argument('--custom-config', type=Path, help='Build the isolated custom-match package with this template')
    parser.add_argument('--package-name', help='Explicit output folder and ZIP label')
    parser.add_argument('--verification-file', type=Path, help='Verification notes included in the distribution')
    args = parser.parse_args()
    if args.version is not None and not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', args.version):
        parser.error('--version must be a numeric major.minor.patch version')
    if args.package_name and not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,119}', args.package_name):
        raise RuntimeError('Invalid package name')
    custom = args.custom_match or bool(args.custom_config)
    config = None
    if args.custom_config:
        config = json.loads(args.custom_config.read_text(encoding='utf-8'))
        if config.get('format') != 'custom-match-config-v1':
            raise RuntimeError('Invalid custom match configuration')
    package_name = args.package_name or (CUSTOM_PACKAGE_NAME if custom else 'OCLR-Windows-x64')
    update = update_metadata(args.version, args.build_number, package_name, stable=args.stable_release,
                             custom=custom, config=config)
    subprocess.run(['npm.cmd' if os.name == 'nt' else 'npm', 'run', 'build'], cwd=ROOT, check=True)
    subprocess.run(['npm.cmd' if os.name == 'nt' else 'npm', 'run', 'build:launcher'], cwd=ROOT, check=True)
    out = ROOT / 'release'
    out.mkdir(exist_ok=True)
    archive = args.node_archive or out / f'node-v{NODE_VERSION}-win-x64.zip'
    if not archive.exists():
        urllib.request.urlretrieve(NODE_URL, archive)
    if sha(archive) != NODE_SHA256:
        raise RuntimeError('Official Windows Node archive SHA256 mismatch')
    stage = out / package_name
    if stage.resolve().parent != out.resolve():
        raise RuntimeError('Package staging directory escaped release/')
    if stage.exists():
        shutil.rmtree(stage)
    app = stage / 'app'
    app.mkdir(parents=True)
    skin = stage / 'User.osk'
    write_tourney_skin(SKIN_SOURCE, skin)
    tosu = bundle_tosu(stage, out / 'tosu-cache')
    for folder in ['dist', 'server', 'src']:
        shutil.copytree(ROOT / folder, app / folder)
    shutil.copytree(ROOT / 'node_modules/rosu-pp-js', app / 'node_modules/rosu-pp-js')
    for suffix in ('prebuilt', 'win32-x64'):
        module = Path('node_modules/@tosuapp') / f'lazer-calculator-{suffix}'
        manifest = json.loads((ROOT / module / 'package.json').read_text(encoding='utf-8'))
        if manifest['version'] != LAZER_VERSION:
            raise RuntimeError(f'Unexpected calculator version in {module}')
        shutil.copytree(ROOT / module, app / module)
    if not (app / 'node_modules/@tosuapp/lazer-calculator-win32-x64/binding.node').is_file():
        raise RuntimeError('Missing Windows x64 lazer-calculator binding')
    (app / 'package.json').write_text('{"type":"module","private":true,"license":"MIT"}\n', encoding='utf-8')
    if args.custom_config:
        shutil.copyfile(args.custom_config, app / 'match-template.json')
    digest = hashlib.sha256()
    inputs = sorted(p for p in app.rglob('*') if p.is_file())
    inputs.append(skin)
    launcher_dir = ROOT / 'tools/windows-launcher'
    inputs += sorted(launcher_dir.glob('*.go'))
    inputs += sorted(launcher_dir.glob('*.syso'))
    inputs += [launcher_dir / 'go.mod', launcher_dir / 'go.sum']
    inputs += sorted(p for p in (launcher_dir / 'frontend/dist').rglob('*') if p.is_file())
    for path in inputs:
        digest.update(path.name.encode())
        digest.update(path.read_bytes())
    if custom:
        digest.update(b'custom-match')
    digest.update(json.dumps(update, sort_keys=True).encode())
    digest.update(NODE_SHA256.encode())
    digest.update(json.dumps(tosu, sort_keys=True).encode())
    build = digest.hexdigest()
    manifest = {'build': build, 'node': NODE_VERSION, 'architecture': 'x64', **update}
    if custom:
        manifest.update(kind='custom-match', template=bool(args.custom_config))
    marker = app / 'portable-build.json'
    marker.write_text(json.dumps(manifest, indent=2)+'\n', encoding='utf-8')
    runtime = stage / 'runtime'
    runtime.mkdir()
    with zipfile.ZipFile(archive) as source:
        prefix = f'node-v{NODE_VERSION}-win-x64/'
        for name in ['node.exe', 'LICENSE']:
            (runtime / name).write_bytes(source.read(prefix + name))
    env = dict(os.environ, GOOS='windows', GOARCH='amd64', CGO_ENABLED='0')
    env.setdefault('GOCACHE', str(out / '.go-cache'))
    flags = f'-H=windowsgui -s -w -X main.buildID={build} -X main.portableMarkerDigest={sha(marker)}'
    executable = 'OCLR.exe'
    if custom:
        flags += ' -X main.servicePort=3011 -X main.entryScript=custom-portable.js -X main.appDataDir=TourneyOverlay -X main.dataSubdir=StreamOverlay'
        flags += r' -X main.instanceMutex=Local\TourneyOverlay.StreamOverlay'
        executable = CUSTOM_EXECUTABLE
    else:
        flags += ' -X main.appDataDir=OCLR -X main.dataSubdir=StreamOverlay'
        flags += r' -X main.instanceMutex=Local\OCLR.StreamOverlay.Portable'
    subprocess.run([args.go, 'build', '-mod=readonly', '-tags', 'desktop,production', '-trimpath', '-ldflags', flags,
                    '-o', str(stage / executable), '.'], cwd=launcher_dir, env=env, check=True)
    guide_source = ROOT / 'docs' / ('custom-match-windows.md' if custom else 'windows-portable.md')
    guide_branch = 'test/custom-match' if custom else 'main'
    shutil.copyfile(guide_source, stage / '使用说明.txt')
    write_windows_guide(guide_source, stage / '使用说明.html',
                        f'https://github.com/OCLR-dev/OCLR-stream-overlay/blob/{guide_branch}/docs/{guide_source.name}')
    verification = args.verification_file
    if not verification and not custom:
        verification = ROOT / 'docs/verification/windows-portable/README.md'
    if not verification and args.custom_config:
        verification = ROOT / 'docs/verification/custom-match/README.md'
    if verification:
        shutil.copyfile(verification, stage / '验证状态.txt')
    if args.custom_config:
        shutil.copyfile(args.custom_config, stage / '比赛配置.json')
        rows = [f"{entry['label']} {entry['beatmapId']} {entry.get('title', '')}".rstrip() for entry in config['pool']]
        (stage / '图池录入.txt').write_text('\n'.join(rows)+'\n', encoding='utf-8')
    shutil.copyfile(ROOT / 'LICENSE', stage / 'LICENSE')
    shutil.copyfile(ROOT / 'THIRD_PARTY_NOTICES.md', stage / 'THIRD_PARTY_NOTICES.md')
    license_dir = stage / 'licenses'
    license_dir.mkdir(exist_ok=True)
    for path in (ROOT / 'tools/packaging/licenses').glob('*'):
        shutil.copyfile(path, license_dir / path.name)
    shutil.copyfile(ROOT / 'node_modules/vue/LICENSE', license_dir / 'Vue-LICENSE')
    shutil.copyfile(ROOT / 'node_modules/@lucide/vue/LICENSE', license_dir / 'Lucide-LICENSE')
    shutil.copyfile(ROOT / 'node_modules/rosu-pp-js/LICENSE', license_dir / 'rosu-pp-js-LICENSE')
    shutil.copyfile(app / 'node_modules/@tosuapp/lazer-calculator-prebuilt/LICENSE', license_dir / 'lazer-calculator-LICENSE')
    source = out / f'lazer-calculator-{LAZER_VERSION}.zip'
    if not source.exists() or sha(source) != LAZER_SHA256:
        urllib.request.urlretrieve(f'https://codeload.github.com/tosuapp/lazer-calculator/zip/refs/tags/v{LAZER_VERSION}', source)
    if sha(source) != LAZER_SHA256:
        raise RuntimeError('lazer-calculator source SHA256 mismatch')
    shutil.copyfile(source, license_dir / 'lazer-calculator-source.zip')
    # The Go runtime is statically linked; include its redistribution license.
    goroot = subprocess.check_output([args.go, 'env', 'GOROOT'], text=True).strip()
    shutil.copyfile(Path(goroot) / 'LICENSE', license_dir / 'Go-LICENSE')
    # Include all locked Go modules' redistribution notices, including Wails
    # and WebView2 loader dependencies; fail rather than silently omit one.
    subprocess.run([args.go, 'mod', 'download', 'all'], cwd=launcher_dir, env=env, check=True)
    modules = subprocess.check_output([args.go, 'list', '-m', '-mod=readonly', '-json', 'all'],
                                     cwd=launcher_dir, env=env, text=True)
    decoder = json.JSONDecoder()
    inventory = []
    while modules.strip():
        module, end = decoder.raw_decode(modules.lstrip())
        modules = modules.lstrip()[end:]
        if module.get('Main'):
            continue
        source = Path(module['Dir'])
        notices = [p for p in source.iterdir() if p.is_file() and
                   p.name.upper().startswith(('LICENSE', 'COPYING', 'NOTICE'))]
        if not notices:
            raise RuntimeError(f"Missing license for {module['Path']}")
        # The installed Windows updater rejects tildes in ZIP member names.
        target = license_dir / 'go' / module['Path'].replace('/', '_').replace('~', '%7E')
        target.mkdir(parents=True)
        for notice in notices:
            shutil.copyfile(notice, target / notice.name)
        inventory.append({'module': module['Path'], 'version': module['Version']})
    (license_dir / 'go-modules.json').write_text(json.dumps(inventory, indent=2)+'\n')
    manifest = {str(p.relative_to(stage)).replace('\\', '/'): sha(p) for p in sorted(stage.rglob('*')) if p.is_file()}
    (stage / 'SHA256SUMS.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False)+'\n', encoding='utf-8')
    result, checksum = write_package_zip(stage, args.version)
    print(json.dumps({'zip': str(result), 'bytes': result.stat().st_size, 'sha256': checksum, 'build': build}, indent=2))


if __name__ == '__main__':
    main()
