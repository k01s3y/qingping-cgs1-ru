"""Build the CGS1 user interface locally from the owner's original SnowApp."""

from __future__ import annotations

import hashlib
from pathlib import Path

from .layout import MAX_STOCK_SIZE, NEW_PATH, OLD_PATH, QRC_MTIME, Slot, discover
from .qml import edits, require

STOCK_SHA256 = "a39016531620a874668ee322f0e976f48e47943742c54c8a7291b9e830c91abb"
STOCK_SIZE = 4_925_568
EN_SHA256 = "4157eaa816ed12659e8d792d20716452a42f516f678da2e3e444aa6067c9d93a"
RU_SHA256 = "63081783418991ae1d66b8c70d4b5d7375519f941b831070f84e302ff6fede15"
ASSETS = Path(__file__).parent
TRANSLATION_OFFSET = 0x2A52C4


def digest(blob: bytes) -> str:
    return hashlib.sha256(blob).hexdigest()


# These fixed offsets are used only for the exact known original.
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


def _patch(source: bytes, translation: int, pages: dict[str, Slot]) -> bytes:
    require(source[translation:translation + 13] == OLD_PATH + b"\0"
            and len(OLD_PATH) == len(NEW_PATH), "Unexpected language path")
    updates = edits({key: slot.read(source, stock=True) for key, slot in pages.items()})
    require(updates.keys() == pages.keys(), "Unexpected QML edit list")
    result = bytearray(source)
    result[translation:translation + len(OLD_PATH)] = NEW_PATH
    for name, slot in pages.items():
        slot.replace(result, updates[name], name)
    require(len(result) == len(source), "SnowApp length changed")
    return bytes(result)


def _launcher(app_sha256: str, stock_sha256: str | None = None) -> bytes:
    content = (ASSETS / "launcher.sh.in").read_text(encoding="utf-8")
    for marker, value in {
        "@STOCK_SHA256@": stock_sha256 or STOCK_SHA256, "@APP_SHA256@": app_sha256,
        "@RU_SHA256@": RU_SHA256, "@EN_SHA256@": EN_SHA256,
    }.items():
        require(content.count(marker) == 1, "Invalid launcher template")
        content = content.replace(marker, value)
    return content.encode("utf-8")


def build(stock_path: str | Path, output_dir: str | Path) -> dict[str, str]:
    """Create four runtime files in an empty directory and return their SHA-256s."""
    stock, destination = Path(stock_path), Path(output_dir)
    require(stock.is_file() and 52 <= stock.stat().st_size <= MAX_STOCK_SIZE, "Unexpected SnowApp size")
    with stock.open("rb") as handle:
        source = handle.read(MAX_STOCK_SIZE + 1)
    original_hash = digest(source)
    if original_hash == STOCK_SHA256 and len(source) == STOCK_SIZE:
        translation, pages, english = TRANSLATION_OFFSET, QML, ENGLISH
    else:
        translation, pages, english = discover(source)
    require(not destination.exists() or (destination.is_dir() and not any(destination.iterdir())),
            "Output directory must be empty")
    en = english.read(source, stock=True)
    ru = (ASSETS / "ru.qm").read_bytes()
    require(digest(en) == EN_SHA256 and digest(ru) == RU_SHA256, "Language catalog mismatch")
    app = _patch(source, translation, pages)
    files = {"SnowApp": app, "ru.qm": ru, "en.qm": en, "launcher.sh": _launcher(digest(app), original_hash)}
    destination.mkdir(parents=True, exist_ok=True)
    checksums = {}
    for name, content in files.items():
        path = destination / name
        with path.open("xb") as target:
            target.write(content)
        require(path.read_bytes() == content, f"Readback failed for {name}")
        checksums[name] = digest(content)
    return checksums
