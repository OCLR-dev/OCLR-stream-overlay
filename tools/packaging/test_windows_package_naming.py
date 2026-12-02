import hashlib
from pathlib import Path
import tempfile
import unittest
import zipfile

from build_windows import ROOT, update_metadata, write_package_zip
from render_windows_guide import write_windows_guide


class WindowsPackageNamingTest(unittest.TestCase):
    def test_only_explicit_releases_use_the_stable_channel(self):
        package = 'OCLR-Windows-x64'
        release = update_metadata('0.4.9', 123, package, stable=True)
        self.assertEqual(release, {'version': '0.4.9', 'buildNumber': 123, 'updateChannel': 'stable', 'label': package})
        self.assertEqual(update_metadata('0.4.0', 124, package)['updateChannel'], 'preview')
        self.assertEqual(update_metadata(None, 0, package)['version'], '')
        with self.assertRaises(ValueError):
            update_metadata(None, 0, package, stable=True)
        with self.assertRaises(ValueError):
            update_metadata('0.4.9', -1, package)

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

    def test_renders_the_shipping_guide_with_tables_and_working_links(self):
        source = ROOT / 'docs/windows-portable.md'
        source_url = 'https://github.com/OCLR-dev/OCLR-stream-overlay/blob/main/docs/windows-portable.md'
        with tempfile.TemporaryDirectory() as tmp:
            destination = Path(tmp) / '使用说明.html'
            write_windows_guide(source, destination, source_url)
            page = destination.read_text(encoding='utf-8')

        self.assertIn('<meta charset="utf-8">', page)
        self.assertIn('<table>', page)
        self.assertIn('<h1 id=', page)
        self.assertIn('href="#6-图池-showcase-演示"', page)
        self.assertIn('id="6-图池-showcase-演示"', page)
