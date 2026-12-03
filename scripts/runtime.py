"""Paths and build helpers shared by Fly Chess training, evaluation, and demo commands."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def cargo_exe():
    found = shutil.which("cargo")
    if found:
        return found
    candidate = Path.home() / ".cargo" / "bin" / ("cargo.exe" if os.name == "nt" else "cargo")
    if candidate.exists():
        return str(candidate)
    raise FileNotFoundError("cargo not found on PATH or in ~/.cargo/bin")


def build_binary(name):
    exe = ROOT / "target/release" / (name + (".exe" if os.name == "nt" else ""))
    cmd = [cargo_exe(), "build", "--release", "--offline", "--target-dir", str(ROOT / "target"), "--bin", name]
    try:
        subprocess.run(cmd, cwd=ROOT, check=True)
    except subprocess.CalledProcessError:
        # Fallback without --offline if lock/cache needs sync
        cmd_online = [cargo_exe(), "build", "--release", "--target-dir", str(ROOT / "target"), "--bin", name]
        subprocess.run(cmd_online, cwd=ROOT, check=True)
    return exe
