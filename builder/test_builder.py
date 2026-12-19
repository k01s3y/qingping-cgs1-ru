"""Run with python -m unittest builder.test_builder from the project root."""

import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest

from . import (
    ASSETS, ENGLISH, EN_SHA256, NEW_PATH, QML, QRC_MTIME, RU_SHA256, STOCK_SHA256,
    STOCK_SIZE, TRANSLATION_OFFSET, _launcher, build, digest,
)


class BuildTests(unittest.TestCase):
    def test_catalog(self):
        self.assertEqual(digest((ASSETS / "ru.qm").read_bytes()), RU_SHA256)

    def test_refuse_wrong_firmware(self):
        with tempfile.TemporaryDirectory() as work:
            source, out = Path(work) / "original", Path(work) / "output"
            for size in (1, STOCK_SIZE):
                source.write_bytes(bytes(size))
                with self.assertRaises(ValueError):
                    build(source, out)
                self.assertFalse(out.exists())

    @unittest.skipUnless(os.environ.get("CGS1_STOCK"), "Set CGS1_STOCK to a private original SnowApp")
    def test_real_build(self):
        source = Path(os.environ["CGS1_STOCK"])
        before = source.read_bytes()
        with tempfile.TemporaryDirectory() as work:
            out = Path(work) / "out"
            hashes = build(source, out)
            self.assertEqual(hashes, build(source, Path(work) / "repeat"))
            self.assertEqual(set(hashes), {"SnowApp", "launcher.sh", "ru.qm", "en.qm"})
            self.assertEqual(hashes["en.qm"], EN_SHA256)
            self.assertEqual(ENGLISH.read(before), (out / "en.qm").read_bytes())
            with self.assertRaises(ValueError):
                build(source, out)

            app = (out / "SnowApp").read_bytes()
            self.assertEqual(len(app), len(before))
            self.assertEqual(app[TRANSLATION_OFFSET:TRANSLATION_OFFSET + len(NEW_PATH)], NEW_PATH)
            self.assertIn(hashes["SnowApp"], (out / "launcher.sh").read_text("utf-8"))
            ranges = [(TRANSLATION_OFFSET, TRANSLATION_OFFSET + len(NEW_PATH))]
            for key, slot in QML.items():
                self.assertNotEqual(slot.read(before), slot.read(app))
                self.assertEqual(int.from_bytes(app[slot.timestamp:slot.timestamp + 8], "big"), QRC_MTIME)
                ranges.extend([(slot.offset, slot.offset + 4 + slot.capacity),
                               (slot.timestamp, slot.timestamp + 8)])
                if shutil.which("qmllint"):
                    path = Path(work) / Path(key).name
                    path.write_bytes(slot.read(app))
                    subprocess.run(["qmllint", str(path)], check=True)
            index = 0
            for start, end in sorted(ranges):
                self.assertLessEqual(index, start)
                self.assertTrue(before[index:start] == app[index:start])
                index = end
            self.assertTrue(before[index:] == app[index:])
            main = QML["/Main/MainPage.qml"].read(app)
            self.assertIn(b'\ninsertPage("airDatasView", "summaryView",', main.split(b"delegate: Component")[0])
            self.assertEqual(main.count(b'name: "newsView"'), 1)
            self.assertTrue(before == source.read_bytes())


@unittest.skipUnless(os.name == "posix" and shutil.which("sha256sum"), "Requires POSIX sh and sha256sum")
class LauncherTests(unittest.TestCase):
    """Substitute shell stand-ins and a private tree. Never run a device binary."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "data"
        self.cfg = self.root / "etc/setting.ini"
        self.ui = self.root / "custom/cgs1-ui"
        self.stock = self.root / "custom/cgs1-setup/stock/SnowApp"
        self.app = self.ui / "SnowApp"
        self.marker = self.ui / "first-run"
        self.language = self.ui / "language"
        self.script = self.root / "launcher.sh"
        for folder in (self.cfg.parent, self.ui, self.stock.parent):
            folder.mkdir(parents=True)
        for app, name in ((self.stock, "stock"), (self.app, "custom")):
            app.write_text(f'#!/bin/sh\necho "{name}"\nprintf "%s\\n" "$@"\n', encoding="utf-8")
            app.chmod(0o755)
        for role in ("weather", "news"):
            runner = self.root / f"custom/cgs1-{role}/start-{role}.sh"
            runner.parent.mkdir()
            runner.write_text(f"echo {role}\n", encoding="utf-8")
        template = _launcher(digest(self.app.read_bytes())).decode("utf-8")
        template = template.replace(STOCK_SHA256, digest(self.stock.read_bytes()))
        for name, checksum in (("ru", RU_SHA256), ("en", EN_SHA256)):
            catalog = self.ui / (name + ".qm")
            catalog.write_bytes(name.encode("ascii"))
            template = template.replace(checksum, digest(catalog.read_bytes()))
        self.script.write_text(template.replace("/data", "./data"), encoding="utf-8")
        self.script.chmod(0o755)

    def launch(self, target="custom"):
        args = ["args with spaces", "42"]
        result = subprocess.run([str(self.script), *args], cwd=self.root.parent, text=True,
                                capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 41 if target == "error" else 0, result.stderr)
        output = ["weather", "news"] if target == "custom" else []
        if target != "error":
            output.extend([target, *args])
        self.assertEqual(result.stdout.splitlines(), output)
        self.assertEqual(bool(result.stderr), target != "custom")

    def test_language(self):
        for first in (True, False):
            for saved in ("ru", "en"):
                for raw in ("4096", "4097", "4098", "missing-field", "missing-section", "missing-file"):
                    with self.subTest(first_run=first, saved=saved, raw=raw):
                        if first:
                            self.marker.touch()
                        self.language.write_text(saved + "\n", encoding="utf-8")
                        self.language.chmod(0o640)
                        if raw == "missing-file":
                            self.cfg.unlink(missing_ok=True)
                        else:
                            section = {"missing-field": "[application]\n", "missing-section": ""}.get(
                                raw, f"[application]\nlanguage={raw}\n")
                            self.cfg.write_text("[other]\nlanguage=8\n" + section + "[next]\nx=1\n",
                                                encoding="utf-8")
                            self.cfg.chmod(0o604)
                        expected = saved if first else {"4097": "en", "4098": "ru"}.get(raw, saved)
                        for _ in range(2):
                            self.launch()
                            self.assertEqual(self.language.read_text().strip(), expected)
                            self.assertEqual((self.root / "rus.qm").read_text(), expected)
                            self.assertFalse(self.marker.exists())
                            self.assertIn("[application]\nlanguage=4096\n", self.cfg.read_text())
                            if raw != "missing-file":
                                self.assertIn("[other]\nlanguage=8\n", self.cfg.read_text())
                                self.assertIn("[next]\nx=1\n", self.cfg.read_text())
                                self.assertEqual(stat.S_IMODE(self.cfg.stat().st_mode), 0o604)
                            self.assertEqual(stat.S_IMODE(self.language.stat().st_mode), 0o640)

    def test_fallback(self):
        self.language.write_bytes(b"ru\n")
        self.marker.touch()
        for path in (self.app, self.ui / "ru.qm"):
            backup = path.read_bytes()
            path.write_bytes(b"corrupt")
            self.launch("stock")
            self.assertTrue(self.marker.exists())
            path.unlink()
            self.launch("stock")
            self.assertTrue(self.marker.exists())
            path.write_bytes(backup)
            path.chmod(0o755)
        self.app.unlink()
        self.stock.write_bytes(b"corrupt")
        self.launch("error")
