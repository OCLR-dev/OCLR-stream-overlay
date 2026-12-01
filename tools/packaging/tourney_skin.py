"""Build or verify the User.osk packaged with the Windows launcher."""
import argparse
from pathlib import Path
import zipfile


SKIN_SOURCE = Path(__file__).resolve().parents[2] / 'assets/tourney-skin/User'


def write_tourney_skin(source, destination):
    if not (source / 'skin.ini').is_file():
        raise ValueError(f'Missing skin.ini in {source}')
    with zipfile.ZipFile(destination, 'w') as archive:
        for path in sorted(source.rglob('*')):
            if path.is_file():
                # Keep the skin at the OSK root and checkout timestamps out of the build ID.
                entry = zipfile.ZipInfo(path.relative_to(source).as_posix())
                entry.create_system = 0
                archive.writestr(entry, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)


def verify_tourney_skin(source, archive):
    files = {p.relative_to(source).as_posix(): p for p in source.rglob('*') if p.is_file()}
    if 'skin.ini' not in files:
        raise ValueError(f'Missing skin.ini in {source}')
    with zipfile.ZipFile(archive) as skin:
        if sorted(skin.namelist()) != sorted(files):
            raise ValueError('Packaged Tourney skin filenames differ from the source directory')
        for name, path in files.items():
            if skin.read(name) != path.read_bytes():
                raise ValueError(f'Packaged Tourney skin file differs from source: {name}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=['pack', 'verify'])
    parser.add_argument('archive', type=Path)
    args = parser.parse_args()
    if args.operation == 'pack':
        write_tourney_skin(SKIN_SOURCE, args.archive)
    else:
        verify_tourney_skin(SKIN_SOURCE, args.archive)
