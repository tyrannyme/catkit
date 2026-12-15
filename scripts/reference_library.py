"""Build or install the shared CC0 library. Requires Python 3.11+, no packages."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import tarfile
import tempfile
from urllib.request import Request, urlopen

APP = Path(__file__).resolve().parents[1]
LOCK = APP / 'fixtures/reference-library.lock.json'
CHUNK = 128 * 1024 * 1024


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def shared_home():
    return Path(os.environ.get('CATKIT_REFERENCE_HOME') or
                str(Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share') / 'catkit/reference-library'))


def bundle(source, output, base_url, lock):
    source, output = source.resolve(), output.resolve()
    if output.is_relative_to(source):
        raise ValueError('Archive output must be outside the library')
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as temporary:
        archive = Path(temporary) / 'library.tar.gz'
        with archive.open('wb') as raw, gzip.GzipFile(fileobj=raw, mode='wb', filename='', mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode='w|') as tar:
                for item in sorted(source.rglob('*')):
                    if item.is_symlink():
                        raise ValueError(f'Symlinks are not supported: {item}')
                    if not item.is_file():
                        continue
                    info = tar.gettarinfo(str(item), item.relative_to(source).as_posix())
                    info.uid = info.gid = info.mtime = 0
                    info.uname = info.gname = ''
                    info.mode = 0o644
                    with item.open('rb') as contents:
                        tar.addfile(info, contents)
        version = digest(archive)
        target = output / version
        target.mkdir(exist_ok=True)
        parts = []
        with archive.open('rb') as stream:
            while data := stream.read(CHUNK):
                name = f'library.tar.gz.part{len(parts):03d}'
                part = target / name
                part.write_bytes(data)
                parts.append({'file': name, 'bytes': len(data), 'sha256': digest(part),
                              'url': f'{base_url.rstrip("/")}/{version}/{name}'})
        catalog = json.loads((source / 'catalog.json').read_text())
        result = {'schema_version': 1, 'sha256': version, 'archive_bytes': archive.stat().st_size,
                  'unpacked_bytes': sum(p.stat().st_size for p in source.rglob('*') if p.is_file()),
                  'packs': len(catalog['packs']), 'assets': sum(p['asset_count'] for p in catalog['packs']),
                  'parts': parts}
        lock.write_text(json.dumps(result, indent=2) + '\n')
        print(f'Built {len(parts)} parts in {target}', flush=True)


def extract(archive, destination):
    # Never extract links, absolute paths, parent traversal, or platform separators.
    with tarfile.open(archive, 'r:gz') as tar:
        for member in tar:
            rel = PurePosixPath(member.name)
            if (not member.isfile() or rel.is_absolute() or '..' in rel.parts
                    or '\\' in member.name or ':' in member.name):
                raise ValueError(f'Unsafe archive member: {member.name}')
            target = destination.joinpath(*rel.parts)
            if target.exists():
                raise ValueError(f'Duplicate archive member: {member.name}')
            target.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(member) as src, target.open('wb') as dst:
                shutil.copyfileobj(src, dst)


def install(lock, home, source=None):
    manifest = json.loads(lock.read_text())
    version = manifest['sha256']
    if manifest['schema_version'] != 1 or len(version) != 64 or any(c not in '0123456789abcdef' for c in version):
        raise ValueError('Unsupported library manifest')
    home.mkdir(parents=True, exist_ok=True)
    destination = home / version
    if destination.exists():
        if ((destination / '.installed').is_file()
                and (destination / '.installed').read_text().strip() == version
                and (destination / 'catalog.json').is_file()):
            print(f'Already installed: {destination}')
            return destination
        raise ValueError(f'Incomplete installation at {destination}; preserve or remove it before retrying')
    required = manifest['archive_bytes'] + manifest['unpacked_bytes'] + 64 * 1024 * 1024
    if shutil.disk_usage(home).free < required:
        raise ValueError(f'Need {required / 1024**3:.2f} GiB free in {home}')
    with tempfile.TemporaryDirectory(prefix='.install-', dir=home) as temporary:
        temporary = Path(temporary)
        archive = temporary / 'library.tar.gz'
        with archive.open('wb') as output:
            for part in manifest['parts']:
                print(f'Downloading {part["file"]}', flush=True)
                location = source / part['file'] if source else part['url']
                if source and (Path(part['file']).name != part['file']):
                    raise ValueError('Invalid part filename')
                with (location.open('rb') if source else urlopen(Request(location, headers={'User-Agent': 'CatKit-Reference-Library/1.0'}), timeout=120)) as response:
                    sha, size = hashlib.sha256(), 0
                    while data := response.read(1024 * 1024):
                        size += len(data)
                        if size > part['bytes']:
                            raise ValueError('Download exceeds manifest size')
                        sha.update(data)
                        output.write(data)
                if size != part['bytes'] or sha.hexdigest() != part['sha256']:
                    raise ValueError(f'Checksum mismatch: {part["file"]}')
        if archive.stat().st_size != manifest['archive_bytes'] or digest(archive) != version:
            raise ValueError('Archive checksum mismatch')
        stage = temporary / 'unpacked'
        stage.mkdir()
        extract(archive, stage)
        catalog = json.loads((stage / 'catalog.json').read_text())
        if len(catalog['packs']) != manifest['packs']:
            raise ValueError('Pack count mismatch')
        (stage / '.installed').write_text(version + '\n')
        try:
            stage.rename(destination)
        except OSError:
            # Another worktree may have finished the same immutable installation.
            if not (destination / '.installed').is_file() or (destination / '.installed').read_text().strip() != version:
                raise
        print(f'Installed {manifest["packs"]} packs at {destination}', flush=True)
    return destination


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--lock', type=Path, default=LOCK)
    sub = parser.add_subparsers(dest='command', required=True)
    build = sub.add_parser('bundle')
    build.add_argument('source', type=Path)
    build.add_argument('output', type=Path)
    build.add_argument('--base-url', required=True)
    setup = sub.add_parser('install')
    setup.add_argument('--home', type=Path, default=shared_home())
    setup.add_argument('--source', type=Path, help='Local directory of archive parts instead of R2')
    args = parser.parse_args()
    if args.command == 'bundle':
        bundle(args.source, args.output, args.base_url, args.lock)
    else:
        install(args.lock, args.home, args.source)


if __name__ == '__main__':
    main()
