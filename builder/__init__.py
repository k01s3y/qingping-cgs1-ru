"""Build the CGS1 user interface locally from the owner's original SnowApp."""

from __future__ import annotations

import hashlib
from pathlib import Path
import struct
from typing import NamedTuple
import zlib

from .qml import edits, require

STOCK_SHA256 = "a39016531620a874668ee322f0e976f48e47943742c54c8a7291b9e830c91abb"
STOCK_SIZE = 4_925_568
EN_SHA256 = "4157eaa816ed12659e8d792d20716452a42f516f678da2e3e444aa6067c9d93a"
RU_SHA256 = "63081783418991ae1d66b8c70d4b5d7375519f941b831070f84e302ff6fede15"
ASSETS = Path(__file__).parent
TRANSLATION_OFFSET = 0x2A52C4
OLD_PATH = b":/LANG_US.qm"
NEW_PATH = b"/data/rus.qm"
# Fixed release time in milliseconds. Bump when changing the QML to invalidate
# the Qt disk cache without encoding the user's local clock in the output.
QRC_MTIME = 1_797_638_400_000


def digest(blob: bytes) -> str:
    return hashlib.sha256(blob).hexdigest()


class Slot(NamedTuple):
    """Qt resource offsets from this exact factory image, in bytes."""

    offset: int       # Outer big-endian stored length, followed by payload
    capacity: int     # Excluding the outer length
    timestamp: int    # mtime in the corresponding 22-byte resource table entry
    compressed: bool = True

    def read(self, image: bytes, *, stock: bool = False) -> bytes:
        size = struct.unpack_from(">I", image, self.offset)[0]
        require(0 < size <= self.capacity and (not stock or size == self.capacity),
                "Unexpected Qt resource length")
        start = self.offset + 4
        payload = image[start:start + size]
        if not self.compressed:
            return payload
        size = struct.unpack_from(">I", payload)[0]
        data = zlib.decompress(payload[4:])
        require(len(data) == size, "Qt resource decompression failed")
        return data

    def replace(self, image: bytearray, content: bytes, name: str) -> None:
        data = content
        if self.compressed:
            data = struct.pack(">I", len(content)) + zlib.compress(content, 9)
        require(len(data) <= self.capacity, f"Qt resource too large for {name}")
        end = self.offset + 4 + self.capacity
        image[self.offset:end] = struct.pack(">I", len(data)) + data.ljust(self.capacity, b"\0")
        struct.pack_into(">Q", image, self.timestamp, QRC_MTIME)
        require(self.read(image) == content, f"Qt resource readback failed for {name}")


# The full input size and SHA-256 are checked before using any offset.
QML = {
    "/Guide/Language.qml": Slot(2920387, 2273, 2815384, False),
    "/Main/MainPage.qml": Slot(2993196, 1781, 2817496),
    "/Main/Views/Summary/SummaryView.qml": Slot(3000968, 584, 2817738),
    "/Modules/DateTime/DateTimePage.qml": Slot(2948617, 684, 2814482),
    "/Modules/Language/LanguagePage.qml": Slot(2992335, 857, 2814592),
    "/ScreenSaver/AnalogClock/AnalogClockPage.qml": Slot(2832111, 1316, 2813470),
    "/ScreenSaver/FlipClock/FlipClockPage.qml": Slot(2837626, 734, 2813514),
    "/ScreenSaver/FlipClock/FlipClockWithReadingsPage.qml": Slot(2838364, 841, 2813558),
}
ENGLISH = Slot(3780321, 5344, 3652468)


def _patch(source: bytes) -> bytes:
    require(source[TRANSLATION_OFFSET:TRANSLATION_OFFSET + 13] == OLD_PATH + b"\0"
            and len(OLD_PATH) == len(NEW_PATH), "Unexpected language path")
    updates = edits({key: slot.read(source, stock=True) for key, slot in QML.items()})
    require(updates.keys() == QML.keys(), "Unexpected QML edit list")
    result = bytearray(source)
    result[TRANSLATION_OFFSET:TRANSLATION_OFFSET + len(OLD_PATH)] = NEW_PATH
    for name, slot in QML.items():
        slot.replace(result, updates[name], name)
    require(len(result) == len(source), "SnowApp length changed")
    return bytes(result)


def _launcher(app_sha256: str) -> bytes:
    content = (ASSETS / "launcher.sh.in").read_text(encoding="utf-8")
    for marker, value in {
        "@STOCK_SHA256@": STOCK_SHA256, "@APP_SHA256@": app_sha256,
        "@RU_SHA256@": RU_SHA256, "@EN_SHA256@": EN_SHA256,
    }.items():
        require(content.count(marker) == 1, "Invalid launcher template")
        content = content.replace(marker, value)
    return content.encode("utf-8")


def build(stock_path: str | Path, output_dir: str | Path) -> dict[str, str]:
    """Create four runtime files in an empty directory and return their SHA-256s."""
    stock, destination = Path(stock_path), Path(output_dir)
    error = "Expected the original CGS1 SnowApp for firmware 4.1.8_0287"
    require(stock.is_file() and stock.stat().st_size == STOCK_SIZE, error)
    source = stock.read_bytes()
    require(digest(source) == STOCK_SHA256, error)
    require(not destination.exists() or (destination.is_dir() and not any(destination.iterdir())),
            "Output directory must be empty")
    en = ENGLISH.read(source, stock=True)
    ru = (ASSETS / "ru.qm").read_bytes()
    require(digest(en) == EN_SHA256 and digest(ru) == RU_SHA256, "Language catalog mismatch")
    app = _patch(source)
    files = {"SnowApp": app, "ru.qm": ru, "en.qm": en, "launcher.sh": _launcher(digest(app))}
    destination.mkdir(parents=True, exist_ok=True)
    checksums = {}
    for name, content in files.items():
        path = destination / name
        with path.open("xb") as target:
            target.write(content)
        require(path.read_bytes() == content, f"Readback failed for {name}")
        checksums[name] = digest(content)
    return checksums
