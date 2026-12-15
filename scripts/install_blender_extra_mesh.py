"""Install CatKit's pinned Extra Mesh Objects source outside Blender's profile.

Run explicitly: python scripts/install_blender_extra_mesh.py
No model job downloads or enables extensions.
"""

import argparse
import hashlib
import io
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import tempfile
import tomllib
from urllib.request import Request, urlopen
import zipfile


VERSION = "0.4.1"
SHA256 = "c85ce4bb2820d5af26b4dad66bf1a0fdeb4bfeffc668c5e4f098f1e416ed434b"
URL = (
    "https://extensions.blender.org/download/sha256:"
    f"{SHA256}/add-on-extra-mesh-objects-v{VERSION}.zip"
)


def default_target():
    data_home = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    return Path(os.environ.get("CATKIT_BLENDER_ADDONS_DIR") or data_home / "CatKit/blender-addons")


def check_install(folder):
    manifest = folder / "blender_manifest.toml"
    if not manifest.is_file():
        return False
    info = tomllib.loads(manifest.read_text(encoding="utf-8"))
    return (info.get("id") == "extra_mesh_objects"
            and info.get("version") == VERSION
            and (folder / "add_mesh_gears.py").is_file()
            and (folder / "add_mesh_beam_builder.py").is_file()
            and (folder / "add_mesh_round_cube.py").is_file()
            and (folder / "add_mesh_gemstones.py").is_file())


def install(target, archive=None):
    target = Path(target).expanduser().resolve()
    destination = target / f"extra_mesh_objects-{VERSION}"
    if check_install(destination):
        return destination
    raw = Path(archive).read_bytes() if archive else urlopen(
        Request(URL, headers={"User-Agent": "CatKit/0.1 (Blender extension setup)"}),
        timeout=30,
    ).read()
    if hashlib.sha256(raw).hexdigest() != SHA256:
        raise ValueError("Extra Mesh Objects archive SHA-256 did not match the pinned release")
    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="extra-mesh-", dir=target) as temp:
        staging = Path(temp) / "extension"
        staging.mkdir()
        with zipfile.ZipFile(io.BytesIO(raw)) as bundle:
            for item in bundle.infolist():
                member = PurePosixPath(item.filename)
                if member.is_absolute() or ".." in member.parts or "\\" in item.filename:
                    raise ValueError("Extra Mesh Objects archive contains an invalid path")
                if stat.S_IFMT(item.external_attr >> 16) == stat.S_IFLNK:
                    raise ValueError("Extra Mesh Objects archive contains a symlink")
                output = staging.joinpath(*member.parts)
                if item.is_dir():
                    output.mkdir(parents=True, exist_ok=True)
                else:
                    output.parent.mkdir(parents=True, exist_ok=True)
                    output.write_bytes(bundle.read(item))
        if not check_install(staging):
            raise ValueError("Extra Mesh Objects archive has an unexpected manifest or layout")
        if destination.exists():
            shutil.rmtree(destination)
        staging.rename(destination)
    return destination


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", type=Path, default=default_target(),
                        help="Parent add-on directory (default: XDG data/CatKit/blender-addons)")
    parser.add_argument("--archive", type=Path, help="Use a locally downloaded pinned zip")
    args = parser.parse_args()
    print(install(args.target, args.archive))
