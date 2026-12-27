#!/usr/bin/env python3
"""Restore the pinned upstream Chromium tree without unpacking over the checkout."""
import argparse
import hashlib
import os
from pathlib import Path, PureWindowsPath
import shutil
import stat
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
VERSION = "160.0.8195.19"
ARCHIVE = f"chromium-{VERSION}.tar.xz"
URL = f"https://commondatastorage.googleapis.com/chromium-browser-official/{ARCHIVE}"
SIZE = 4_819_274_836
SHA256 = "243a744c8bc415360efcb3ff19e3bd22bba32bf49d2ab4b837a685b751fff69a"
MARKER = f".mdr_tarball_{VERSION}_ok"
MANIFEST = "scripts/chromium-overlay.txt"


def ensure(ok: bool, message: str) -> None:
    if not ok:
        raise RuntimeError(message)


def plain(path: Path) -> None:
    """Reject symlinks and Windows reparse points, including junctions."""
    info = path.lstat()
    ensure(not stat.S_ISLNK(info.st_mode) and not (
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    ), f"Unexpected link or reparse point: {path}")


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def manifest(root: Path) -> set[Path]:
    entries = set()
    for line in (root / MANIFEST).read_text(encoding="utf-8-sig").splitlines():
        prefix = "chromium/src/"
        name = line.removeprefix(prefix)
        parts = name.split("/")
        reserved = (os.path.isreserved(name) if hasattr(os.path, "isreserved")
                    else any(PureWindowsPath(part).is_reserved() for part in parts))
        ensure(line.startswith(prefix) and not any(c in name for c in '\\:"<>|?*')
               and all(part and part.lower() not in (".", "..", ".git", MARKER, "deps")
                       and not part.endswith((".", " ")) for part in parts)
               and not reserved, f"Invalid overlay path: {line!r}")
        path = Path(*parts)
        ensure(path not in entries, f"Duplicate overlay path: {line}")
        entries.add(path)
    ensure(Path("chrome/VERSION") in entries, f"Missing chrome/VERSION in {MANIFEST}")
    return entries


def snapshot(src: Path, entries: set[Path]) -> dict[Path, str]:
    """Only a tree containing the exact overlay set can ever be switched out."""
    directories = {p for path in entries for p in path.parents}
    hashes = {}
    for directory in sorted(directories):
        folder = src / directory
        plain(folder)
        for item in folder.iterdir():
            rel = item.relative_to(src)
            ensure(rel in entries or rel in directories,
                   f"Existing source or extra file: {item}. Use a fresh clone.")
            plain(item)
            if rel in entries:
                ensure(item.is_file(), f"Not a regular overlay file: {item}")
                hashes[rel] = digest(item)
            else:
                ensure(item.is_dir(), f"Not a directory: {item}")
    ensure(entries == hashes.keys(), f"Missing overlay files: {sorted(entries - hashes.keys())[:3]}")
    return hashes


def locate_archive(root: Path, download: bool) -> Path:
    directory = root / "downloads"
    path = directory / ARCHIVE
    if os.path.lexists(directory):
        plain(directory)
    if not os.path.lexists(path):
        ensure(download, f"Missing {path}. Use --download or supply the original archive.")
        subprocess.run([
            sys.executable, str(root / "fetch-resumable.py"), "--url", URL,
            "--out", str(path), "--size", str(SIZE), "--sha256", SHA256,
        ], check=True)
    plain(path)
    print(f"Verifying {ARCHIVE} ...", flush=True)
    ensure(path.is_file() and path.stat().st_size == SIZE and digest(path) == SHA256,
           "Archive size or SHA256 mismatch. Existing archive left untouched.")
    return path


def restore(root: Path, check: bool, download: bool) -> None:
    parent = root / "chromium"
    src = parent / "src"
    plain(parent)
    ensure(os.path.lexists(src), f"Missing {src}. Check for a .mdr-overlay-backup-* directory.")
    plain(src)
    if os.path.lexists(src / MARKER) or os.path.lexists(src / "DEPS"):
        for path in (src / MARKER, src / "DEPS"):
            if os.path.lexists(path):
                plain(path)
        ensure((src / MARKER).is_file() and (src / "DEPS").is_file()
               and (src / MARKER).read_text(encoding="utf-8").strip() == VERSION,
               "Existing or partial Chromium tree detected. Refusing to overwrite it.")
        print(f"Existing Chromium {VERSION} tree detected. Left unchanged.")
        return

    entries = manifest(root)
    before = snapshot(src, entries)
    archive = locate_archive(root, download)
    print(f"Verified archive and {len(entries)} overlay files.", flush=True)
    if check:
        return

    stage = Path(tempfile.mkdtemp(prefix=".mdr-restore-", dir=parent))
    backup = parent / stage.name.replace(".mdr-restore-", ".mdr-overlay-backup-")
    print(f"Extracting into {stage}. Leave chromium/src unchanged until done.", flush=True)
    # Use the same Windows tar behavior as prepare-chromium-from-tarball.py.
    subprocess.run(["tar.exe", "-xf", str(archive), "-C", str(stage),
                    "--strip-components=1"], check=True)
    version = dict(line.split("=", 1) for line in
                   (stage / "chrome/VERSION").read_text(encoding="utf-8").splitlines())
    extracted = ".".join(version[k] for k in ("MAJOR", "MINOR", "BUILD", "PATCH"))
    ensure(extracted == VERSION and (stage / "DEPS").is_file(), "Incomplete or incorrect upstream tree")
    for rel, expected in before.items():
        target = stage / rel
        for directory in reversed(rel.parents):
            dest = stage / directory
            dest.mkdir(exist_ok=True)
            plain(dest)
        if os.path.lexists(target):
            plain(target)
            ensure(target.is_file(), f"Upstream conflict: {rel}")
            target.unlink()  # Only an upstream file inside the new private staging tree.
        shutil.copy2(src / rel, target)
        ensure(digest(target) == expected, f"Overlay changed while restoring: {rel}")
    with (stage / MARKER).open("x", encoding="utf-8") as marker:
        marker.write(VERSION + "\n")

    # Hold the original tree as a backup, including any uncommitted edits.
    # Windows rename refuses an existing destination. Never use replace here.
    ensure(not os.path.lexists(backup), f"Backup already exists: {backup}")
    ensure(manifest(root) == entries and snapshot(src, entries) == before,
           "Checkout changed while extracting. Original tree left in place.")
    print(f"Keeping original overlay at {backup}", flush=True)
    src.rename(backup)
    try:
        stage.rename(src)
    except BaseException:
        if not os.path.lexists(src):
            backup.rename(src)
        raise
    print("Restored. Run python prepare-chromium-from-tarball.py to provision Windows tools.")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="Validate a fresh checkout and local archive only")
    mode.add_argument("--download", action="store_true", help="Fetch the pinned archive if missing")
    args = parser.parse_args()
    try:
        ensure(os.name == "nt" and sys.version_info >= (3, 11), "Requires Windows and Python 3.11+")
        restore(ROOT, args.check, args.download)
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
        print(f"Restore stopped: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
