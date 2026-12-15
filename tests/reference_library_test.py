"""Run with python3 -m unittest discover -s tests -p reference_library_test.py."""
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('reference_library', Path(__file__).resolve().parents[1] / 'scripts/reference_library.py')
library = importlib.util.module_from_spec(spec)
spec.loader.exec_module(library)


class ReferenceLibraryTest(unittest.TestCase):
    def test_round_trip_reproducible_and_shared(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / 'source'
            source.mkdir()
            (source / 'catalog.json').write_text(json.dumps({'packs': [{'asset_count': 1}]}))
            (source / 'model.glb').write_bytes(b'model bytes')
            lock = root / 'lock.json'
            library.bundle(source, root / 'archives', 'https://example.com', lock)
            first = lock.read_bytes()
            library.bundle(source, root / 'archives', 'https://example.com', lock)
            self.assertEqual(first, lock.read_bytes())
            version = json.loads(first)['sha256']
            archive = root / 'archives' / version
            installed = library.install(lock, root / 'shared', archive)
            self.assertEqual((installed / 'model.glb').read_bytes(), b'model bytes')
            self.assertEqual(installed, library.install(lock, root / 'shared', archive))
            part = next(archive.iterdir())
            part.write_bytes(b'corrupt')
            with self.assertRaisesRegex(ValueError, 'Checksum mismatch'):
                library.install(lock, root / 'other', archive)
            self.assertFalse((root / 'other' / version).exists())
            self.assertEqual((installed / 'model.glb').read_bytes(), b'model bytes')

    def test_unsafe_archive_members(self):
        for name, link in [('../escape', False), ('/escape', False), ('C:/escape', False), ('a\\escape', False), ('link', True)]:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                archive = root / 'archive.tar.gz'
                with tarfile.open(archive, 'w:gz') as tar:
                    info = tarfile.TarInfo(name)
                    if link:
                        info.type = tarfile.SYMTYPE
                        info.linkname = '/tmp'
                    else:
                        info.size = 1
                    tar.addfile(info, None if link else io.BytesIO(b'x'))
                with self.assertRaisesRegex(ValueError, 'Unsafe archive member'):
                    library.extract(archive, root / 'out')


if __name__ == '__main__':
    unittest.main()
