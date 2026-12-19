"""Linux/WSL installer simulation. No ADB, network or execution of SnowApp.

Run from the repository root with python3 -m unittest discover -s tests.
Set CGS1_STOCK to a local factory SnowApp to exercise the real builder as well.
"""
import itertools
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import builder
from installer import device, package
from installer.config import Options, SetupError, location


class LocalDevice(device.Device):
    """Run the actual archive and activation scripts against private temporary paths."""

    def __init__(self, root):
        self.root = root
        self.boots = 0
        self.transfers = []
        self.expected_loader = None
        super().__init__(adb="simulation")

    def local(self, path):
        assert path.startswith(("/tmp/", "/data/", "/proc/"))
        result = self.root / path[1:]
        assert result.resolve().is_relative_to(self.root)
        return result

    def relocate(self, script):
        # All paths in these scripts are fixed by the installer. Only substitute
        # device paths. No user-supplied values are expanded into shell scripts.
        for directory in ("/tmp/", "/proc/", "/data"):
            script = script.replace(directory, str(self.root) + directory)
        return "sync() { :; }\n" + script

    def boot(self):
        self.boots += 1
        for marker in (self.root / "tmp").glob("cgs1-reboot-*"):
            marker.unlink()
        exe = self.local("/proc/321/exe")
        exe.unlink(missing_ok=True)
        app = self.local(device.APP)
        if package.digest(app.read_bytes()) == self.expected_loader:
            path = self.local(device.BASE + "/current/launcher.sh")
            # Run language selection and verification, but start no services or ARM binaries.
            launcher = path.read_text()
            launcher = "\n".join(line for line in launcher.splitlines()
                                 if not line.startswith("/bin/sh /data/custom/"))
            launcher = launcher.replace('exec "$base/SnowApp" "$@"', 'ln -s "$base/SnowApp" /proc/321/exe')
            launcher = launcher.replace('exec "$stock" "$@"', 'exit 42')
            assert 'exec ' not in launcher
            subprocess.run(["/bin/sh", "-ec", self.relocate(launcher)], cwd=self.root, check=True, timeout=10)
        else:
            exe.symlink_to(app)

    def run(self, *args, timeout=60):
        op = args[0]
        if op == "get-serialno":
            return "LOCAL-SIM"
        if op in ("pull", "push"):
            self.transfers.append(op)
            if op == "pull":
                shutil.copyfile(self.local(args[1]), args[2])
            else:
                shutil.copyfile(args[1], self.local(args[2]))
            return ""
        assert op == "shell"
        script = args[1]
        if script == "sync; reboot":
            self.boot()
            return ""
        if "sh pending/apply.sh" in script:
            pending = self.local(device.BASE + "/pending/apply.sh")
            shadow = self.root / "apply.sh"
            shadow.write_text(self.relocate(pending.read_text()))
            script = script.replace("sh pending/apply.sh", 'sh "$CGS1_SIM_SCRIPT"')
        stubs = """
id() { echo 0; }
uname() { echo armv7l; }
pidof() { echo 321; }
curl() { :; }
reboot() { exit 1; }
"""
        result = subprocess.run(["/bin/sh", "-c", stubs + self.relocate(script)], cwd=self.root,
                                env=dict(os.environ, CGS1_SIM_SCRIPT=str(self.root / "apply.sh")),
                                capture_output=True, text=True, timeout=timeout)
        # As on the firmware, Device.shell must inspect the success marker.
        return result.stdout.strip()


@unittest.skipUnless(sys.platform.startswith("linux") and Path("/usr/bin/node").is_file(),
                     "requires Linux with /usr/bin/node")
class InstallerTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="cgs1-device-", dir="/tmp")
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        for folder in ("tmp", "proc/321", "data/bin", "data/etc"):
            (root / folder).mkdir(parents=True)
        self.dev = LocalDevice(root)
        self.app = self.dev.local(device.APP)
        self.cfg = self.dev.local("/data/etc/setting.ini")
        self.cfg.write_text("[application]\nlanguage=4097\nvolume=5\n")
        self.base = self.dev.local(device.BASE)
        self.saved_digest = self.base / "stock/sha256"
        self.catalog = self.dev.local("/data/rus.qm")
        self.catalog.write_bytes(b"prior catalog")
        self.stock = b"synthetic factory application"
        self.configure_clock()

    def configure_clock(self):
        # Keep the real two-consecutive-PID startup check without waiting minutes.
        clock = patch.object(device, "time")
        fake = clock.start()
        self.addCleanup(clock.stop)
        fake.monotonic.side_effect = itertools.count(0, 10)

    def prepare(self, real=False, variant=False):
        if real:
            self.stock = Path(os.environ["CGS1_STOCK"]).read_bytes()
            self.assertEqual(package.digest(self.stock), builder.STOCK_SHA256)
            if variant:
                # Vary only the Qt resource timestamp, on a private in-memory copy.
                modified = bytearray(self.stock)
                modified[builder.ENGLISH.timestamp + 7] ^= 1
                self.stock = bytes(modified)
                self.assertNotEqual(package.digest(self.stock), builder.STOCK_SHA256)
        else:
            def synthetic_build(source, dest):
                self.assertEqual(source.read_bytes(), self.stock)
                dest.mkdir()
                binary = b"synthetic modified application"
                files = {"SnowApp": binary, "en.qm": b"English",
                         "ru.qm": (builder.ASSETS / "ru.qm").read_bytes(),
                         "launcher.sh": builder._launcher(package.digest(binary))}
                for name, blob in files.items():
                    (dest / name).write_bytes(blob)
                return {name: package.digest(blob) for name, blob in files.items()}

            for module, name, value in [
                (package, "build", synthetic_build), (builder, "EN_SHA256", package.digest(b"English")),
                *((m, "STOCK_SHA256", package.digest(self.stock)) for m in (builder, device)),
            ]:
                override = patch.object(module, name, value)
                override.start()
                self.addCleanup(override.stop)
        self.dev.expected_loader = package.loader_hash(package.digest(self.stock))
        self.app.write_bytes(self.stock)
        self.app.chmod(0o755)

    def round_trip(self):
        detected = self.dev.inspect()
        self.assertFalse(detected.managed)
        self.assertEqual(detected.original, package.digest(self.stock))
        self.assertEqual(detected.variant, detected.original != builder.STOCK_SHA256)
        feeds = {"defaults": ["tass"], "feeds": [
            {"name": "Demo", "channel": "general", "url": "https://example.org/demo.xml"}]}
        opts = Options("example-only", location("Demo", "-12.25", "45.75", "+05:30"), feeds)
        reports = []
        self.dev.apply(opts, reports.append)
        info = self.dev.inspect()
        self.assertTrue(info.has_backup and info.managed and info.has_key and info.has_location)
        self.assertEqual(info.original, detected.original)
        self.assertEqual(self.dev.local(device.STOCK).read_bytes(), self.stock)
        self.assertEqual(self.saved_digest.read_text().strip(), package.digest(self.stock))
        self.assertEqual(info.installed, self.dev.expected_loader)
        self.assertEqual(self.dev.feeds(), feeds)
        self.assertEqual(package.digest(self.catalog.read_bytes()), builder.RU_SHA256)
        first = (self.base / "current").resolve()
        state = self.base / "state"
        (state / "weather/quota.json").write_text("fixture")
        (state / "ui/language").write_text("en\n")
        self.cfg.write_text(self.cfg.read_text().replace("volume=5", "volume=8"))
        self.dev.apply(Options(), reports.append)
        self.assertEqual(self.saved_digest.read_text().strip(), package.digest(self.stock))
        self.assertEqual(self.dev.local(device.STOCK).read_bytes(), self.stock)
        self.assertNotEqual(first, (self.base / "current").resolve())
        self.assertFalse(first.exists())
        self.assertEqual(package.digest(self.catalog.read_bytes()), builder.EN_SHA256)
        self.assertEqual((state / "weather/quota.json").read_text(), "fixture")
        for name, content in opts.files().items():
            path = state / name
            self.assertEqual(path.read_bytes(), content)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(opts.key, " ".join(reports))
        self.dev.apply(None, reports.append)
        self.assertFalse(self.dev.inspect().managed)
        self.assertFalse(self.base.exists())
        self.assertEqual(self.dev.boots, 3)
        self.assertEqual(self.app.read_bytes(), self.stock)
        self.assertTrue(os.access(self.app, os.X_OK))
        self.assertEqual(self.cfg.read_text(), "[application]\nlanguage=4097\nvolume=8\n")
        self.assertEqual(self.catalog.read_bytes(), b"prior catalog")
        self.assertFalse(list((self.dev.root / "data/custom").iterdir()))
        self.assertFalse(self.dev.local(device.LOCK).exists())

    def test_round_trip(self):
        self.prepare()
        self.round_trip()

    def test_rc1_without_saved_digest_upgrades(self):
        self.prepare()
        self.dev.apply(Options(), lambda _: None)
        # rc1 shipped only for the known baseline and stored no digest file.
        self.saved_digest.unlink()
        self.dev.apply(Options(), lambda _: None)
        self.assertEqual(self.saved_digest.read_text().strip(), package.digest(self.stock))
        self.assertEqual(self.dev.local(device.STOCK).read_bytes(), self.stock)
        self.dev.apply(None, lambda _: None)
        self.assertEqual(self.app.read_bytes(), self.stock)
        self.assertEqual(self.dev.boots, 3)

    def test_skip_then_configure_then_clear_weather(self):
        self.prepare()
        self.catalog.unlink()
        logs = []
        self.dev.apply(Options(), logs.append)
        self.assertFalse(self.dev.inspect().has_key)
        self.assertFalse(self.dev.inspect().has_location)
        opts = Options("example-only", location("Demo", "0", "0", "-03:30"),
                       {"defaults": ["rbc"], "feeds": []})
        self.dev.apply(opts, logs.append)
        self.assertTrue(self.dev.inspect().has_key and self.dev.inspect().has_location)
        weather = self.base / "state/weather"
        (weather / "last-weather.json").write_text("fixture")
        (weather / "quota.json").write_text("history")
        self.dev.apply(Options(clear_weather=True), logs.append)
        self.assertFalse(self.dev.inspect().has_key)
        self.assertFalse(self.dev.inspect().has_location)
        self.assertFalse((weather / "last-weather.json").exists())
        self.assertEqual((weather / "quota.json").read_text(), "history")
        self.assertEqual(self.dev.feeds(), opts.sources)
        self.dev.apply(None, logs.append)
        self.assertFalse(self.catalog.exists())

    def assert_damaged_backup_rejected(self, offset):
        self.dev.apply(Options(), lambda message: None)
        damaged = bytearray(self.stock)
        damaged[offset] ^= 1
        self.dev.local(device.STOCK).write_bytes(damaged)
        self.dev.transfers.clear()
        for options in (Options(), None):
            with self.assertRaises(SetupError):
                self.dev.apply(options, lambda message: None)
        self.assertEqual(self.dev.transfers, [])
        self.assertEqual(self.dev.boots, 1)
        self.assertEqual(package.digest(self.app.read_bytes()), self.dev.expected_loader)
        self.assertEqual(self.saved_digest.read_text().strip(), package.digest(self.stock))

    def test_broken_backup_blocks_update_and_restore(self):
        self.prepare()
        self.assert_damaged_backup_rejected(-1)

    @unittest.skipUnless(os.environ.get("CGS1_STOCK"), "optional local original not supplied")
    def test_factory_round_trip(self):
        self.prepare(real=True)
        self.round_trip()

    @unittest.skipUnless(os.environ.get("CGS1_STOCK"), "optional local original not supplied")
    def test_compatible_variant_round_trip(self):
        self.prepare(real=True, variant=True)
        self.round_trip()

    @unittest.skipUnless(os.environ.get("CGS1_STOCK"), "optional local original not supplied")
    def test_variant_cannot_be_restored_from_different_factory_image(self):
        self.prepare(real=True, variant=True)
        # Reverting the timestamp makes a valid factory file, but the wrong backup.
        self.assert_damaged_backup_rejected(builder.ENGLISH.timestamp + 7)

    @unittest.skipUnless(os.environ.get("CGS1_STOCK"), "optional local original not supplied")
    def test_variant_without_digest_cannot_use_rc1_exception(self):
        self.prepare(real=True, variant=True)
        self.dev.apply(Options(), lambda _: None)
        self.saved_digest.unlink()
        self.dev.transfers.clear()
        for options in (Options(), None):
            with self.assertRaises(SetupError):
                self.dev.apply(options, lambda _: None)
        self.assertEqual(self.dev.transfers, [])
        self.assertEqual(self.dev.boots, 1)
        self.assertFalse(self.saved_digest.exists())

    def assert_unknown_rejected(self, image, transfers):
        self.app.write_bytes(image)
        self.app.chmod(0o755)
        before = {p: p.stat().st_mtime_ns for p in self.dev.root.rglob("*")}
        with self.assertRaises(SetupError):
            self.dev.apply(Options(), lambda message: None)
        self.assertEqual(self.dev.transfers, transfers)
        self.assertEqual(self.dev.boots, 0)
        self.assertEqual(self.app.read_bytes(), image)
        self.assertEqual({p: p.stat().st_mtime_ns for p in self.dev.root.rglob("*")}, before)
        self.assertFalse(self.base.exists())
        self.assertFalse(self.dev.local(device.LOCK).exists())

    def test_unrecognized_firmware_stops_before_transfer(self):
        self.assert_unknown_rejected(b"unsupported firmware", [])

    def test_unknown_elf_with_factory_size_is_pulled_once_and_never_written(self):
        image = b"\x7fELF\x01\x01\x01".ljust(builder.STOCK_SIZE, b"\x00")
        self.assert_unknown_rejected(image, ["pull"])
