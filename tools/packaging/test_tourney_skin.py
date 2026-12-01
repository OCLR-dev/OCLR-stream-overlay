from pathlib import Path
import os
import tempfile
import unittest
import zipfile

from tourney_skin import verify_tourney_skin, write_tourney_skin


class TourneySkinPackagingTest(unittest.TestCase):
    def test_archives_skin_contents_and_empty_placeholders_without_an_outer_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / 'User'
            (source / 'nested').mkdir(parents=True)
            files = {
                'skin.ini': b'[General]\r\nName: User\r\n',
                'spinnerspin.wav': b'',
                'nested/音效.ogg': b'OggS\x00\xff',
            }
            for name, contents in files.items():
                (source / name).write_bytes(contents)

            output = root / 'User.osk'
            write_tourney_skin(source, output)
            verify_tourney_skin(source, output)
            with zipfile.ZipFile(output) as archive:
                self.assertCountEqual(archive.namelist(), files)
                self.assertEqual({name: archive.read(name) for name in files}, files)
            original = output.read_bytes()
            for name in files:
                os.utime(source / name, (1_000_000_000, 1_000_000_000))
            write_tourney_skin(source, output)
            self.assertEqual(output.read_bytes(), original)
            (source / 'spinnerspin.wav').write_bytes(b'unexpected audio')
            with self.assertRaisesRegex(ValueError, 'spinnerspin.wav'):
                verify_tourney_skin(source, output)
            (source / 'spinnerspin.wav').unlink()
            with self.assertRaisesRegex(ValueError, 'filenames'):
                verify_tourney_skin(source, output)

    def test_missing_skin_ini_fails_before_creating_an_archive(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            output = root / 'User.osk'
            with self.assertRaisesRegex(ValueError, 'skin.ini'):
                write_tourney_skin(root, output)
            self.assertFalse(output.exists())
