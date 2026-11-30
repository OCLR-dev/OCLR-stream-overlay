import hashlib
from pathlib import Path
import tempfile
import unittest
import zipfile

from build_windows import write_package_zip


class WindowsPackageNamingTest(unittest.TestCase):
    def test_keeps_the_internal_folder_and_matches_the_checksum_filename(self):
        for package, version, suffix in [
            ('OCLR-Windows-x64', '0.4.7', '-v0.4.7'),
            ('OCLR-Custom-Match-Windows-x64', '0.1.0', '-v0.1.0'),
            ('OCLR-Windows-x64', None, ''),
        ]:
            with self.subTest(package=package, version=version), tempfile.TemporaryDirectory() as tmp:
                stage = Path(tmp) / package
                stage.mkdir()
                (stage / 'README.txt').write_text('portable package', encoding='utf-8')

                archive, checksum = write_package_zip(stage, version)
                self.assertEqual(archive.name, f'{package}{suffix}.zip')
                with zipfile.ZipFile(archive) as source:
                    self.assertEqual(source.namelist(), [f'{package}/README.txt'])
                self.assertEqual(checksum, hashlib.sha256(archive.read_bytes()).hexdigest())
                self.assertEqual(
                    archive.with_suffix('.zip.sha256').read_bytes(),
                    f'{checksum}  {archive.name}\n'.encode('ascii'),
                )
