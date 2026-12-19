"""Build a public source ZIP and optionally the Windows installer from the same manifest."""
import argparse
from hashlib import sha256
from importlib.metadata import distribution
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.dont_write_bytecode = True

from installer import VERSION
from installer.package import RESOURCES, check_resources

NAME = "CGS1-Setup"
MANIFEST = ROOT / "tools/public-files.txt"


def public_files():
    names = MANIFEST.read_text(encoding="utf-8").splitlines()
    if len(set(names)) != len(names) or not set(RESOURCES).issubset(names):
        raise SystemExit("Check release manifest for duplicates or missing assets")
    for name in names:
        file = ROOT / name
        if not file.is_file() or file.resolve() != file or not file.is_relative_to(ROOT) or ".." in file.parts:
            raise SystemExit("Invalid release path: " + name)
        if file.stat().st_size > 512000 or file.name.lower() in (
                "key", "snowapp", "feeds.json", "location.json", "setting.ini", "original", "en.qm"):
            raise SystemExit("Refusing private or generated file: " + name)
    check_resources()
    return names


def build_windows(tree, out):
    if sys.platform != "win32":
        raise SystemExit("Build the Windows installer on Windows")
    work = tree.parent / "work"
    args = [sys.executable, "-B", "-m", "PyInstaller", "--onefile", "--windowed", "--noupx",
            "--noconfirm", "--log-level", "WARN", "--name", NAME, "--specpath", str(work),
            "--workpath", str(work), "--distpath", str(out)]
    for name in RESOURCES:
        args += ["--add-data", f"{tree / name}{os.pathsep}{Path(name).parent}"]
    for package in ("certifi", "pyinstaller"):
        dist = distribution(package)
        for file in dist.files:
            if "licenses" in file.parts and file.name in ("COPYING.txt", "LICENSE"):
                args += ["--add-data", f"{dist.locate_file(file)}{os.pathsep}notices/{package}"]
    for path in ("LICENSE.txt", "tcl/tcl8.6/license.terms", "tcl/tk8.6/license.terms"):
        notice = Path(sys.base_prefix) / path
        if notice.is_file():
            args += ["--add-data", f"{notice}{os.pathsep}notices/python/{Path(path).parent}"]
    args += ["--add-data", f"{tree / 'THIRD_PARTY.md'}{os.pathsep}notices", str(tree / "setup_cgs1.py")]
    subprocess.run(args, cwd=tree, check=True)
    exe = out / (NAME + ".exe")
    subprocess.run([exe, "--self-test"], timeout=60, check=True, cwd=out)
    return exe


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--windows", action="store_true", help="also build a single-file Windows EXE")
    parser.add_argument("--out", type=Path, default=ROOT / "dist")
    opts = parser.parse_args()
    out = opts.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    source = out / ("CGS1-" + VERSION + "-source.zip")
    names = public_files()
    artifacts = [source]
    with tempfile.TemporaryDirectory(prefix="cgs1-release-") as temp:
        tree = Path(temp) / "CGS1"
        with ZipFile(source, "w", compression=ZIP_DEFLATED) as z:
            for name in names:
                file = tree / name
                file.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / name, file)
                z.writestr("CGS1/" + name, file.read_bytes())
        if opts.windows:
            artifacts.append(build_windows(tree, out))
    sums = "".join(f"{sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in artifacts)
    (out / "SHA256SUMS.txt").write_text(sums, encoding="ascii", newline="\n")
    print(f"Included {len(names)} public files")
    print(sums)


if __name__ == "__main__":
    main()
