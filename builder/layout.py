"""Locate compatible Qt 5 resources in an unexecuted CGS1 ELF image.

The ELF symbol table identifies independent RCC arrays. We match files by their
full Qt paths, never by scanning for a fragment of QML or assuming a fixed delta.
"""
from __future__ import annotations

from hashlib import sha256
import struct
from typing import NamedTuple
import zlib

from .qml import require

MAX_STOCK_SIZE = 8 * 1024 * 1024
MAX_PAGE = 256 * 1024
OLD_PATH = b":/LANG_US.qm"
NEW_PATH = b"/data/rus.qm"
QRC_MTIME = 1_797_638_400_000


class Slot(NamedTuple):
    offset: int       # Outer big-endian size followed by the stored bytes
    capacity: int     # Excludes the four size bytes
    timestamp: int    # mtime in the corresponding 22-byte resource table entry
    compressed: bool = True

    def read(self, image: bytes, *, stock: bool = False) -> bytes:
        size = struct.unpack_from(">I", image, self.offset)[0]
        start = self.offset + 4
        require(0 < size <= self.capacity <= MAX_PAGE and (not stock or size == self.capacity)
                and start + size <= len(image), "Unexpected Qt resource length")
        payload = image[start:start + size]
        if not self.compressed:
            return payload
        require(size > 4, "Truncated compressed resource")
        expected = struct.unpack_from(">I", payload)[0]
        require(0 < expected <= MAX_PAGE, "Excessive page length")
        stream = zlib.decompressobj()
        try:
            data = stream.decompress(payload[4:], expected + 1)
        except zlib.error as exc:
            raise ValueError("Invalid resource compression") from exc
        require(stream.eof and not stream.unused_data and len(data) == expected,
                "Qt resource decompression failed")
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


# Fingerprint the *uncompressed* pages we edit. RCC compression, resource
# ordering, unrelated screens, toolchain metadata and file offsets may change.
PAGES = {
    "/Guide/Language.qml": "202db49e1c54619a68b098d7196c020961c9dfb0dcab62a8a954feb9c92d0809",
    "/Main/MainPage.qml": "de819e4caea58bbb7c822af747e90e9ff2d997fbd32a5102fca8efe45b939e48",
    "/Main/Views/Summary/SummaryView.qml": "be3694a42ac64397e10ee164981e9767e25881f3a502f6303a6c6972076831ec",
    "/Modules/DateTime/DateTimePage.qml": "1af10e4d6098bd0a6588197df55fba2bb8511da32ffd687b030baec1bcda342b",
    "/Modules/Language/LanguagePage.qml": "fa4c0439db5ee9057c5427f52b4c88c59bba48a948dcd236f8546919cdabe284",
    "/ScreenSaver/AnalogClock/AnalogClockPage.qml": "e178f545f0c0759efbb105f0291ed4e56964ea6b96237c29b47f32bb6d44ec09",
    "/ScreenSaver/FlipClock/FlipClockPage.qml": "e539fb802f29446284c783542d3e43a2f03fa98bd614689088c247af3d4e849b",
    "/ScreenSaver/FlipClock/FlipClockWithReadingsPage.qml": "c97b599fec0515d5ed9f71d4cc618be9e35d8bd1ecd628b8c572037f3bded012",
}


def _elf(image):
    require(52 <= len(image) <= MAX_STOCK_SIZE, "Invalid SnowApp size")
    (ident, kind, machine, version, entry, ph, sh, flags, ehsize, phsize,
     phnum, shsize, shnum, strings) = struct.unpack_from("<16sHHIIIIIHHHHHH", image)
    require(ident[:7] == b"\x7fELF\x01\x01\x01" and ident[7] in (0, 3) and kind == 2
            and machine == 40 and version == 1 and (flags & 0xFF000600) == 0x05000400,
            "Expected an ARM32 hard-float CGS1 executable")
    require((ehsize, phsize, shsize) == (52, 32, 40) and 1 <= phnum <= 64
            and 0 < strings < shnum <= 256 and ph >= 52 and ph + phnum * 32 <= sh
            and sh + shnum * 40 == len(image), "Invalid ELF tables")
    sections = [struct.unpack_from("<10I", image, sh + 40*i) for i in range(shnum)]
    segments = [struct.unpack_from("<8I", image, ph + 32*i) for i in range(phnum)]
    for kind, pos, addr, _, length, memory, attrs, _ in segments:
        require(pos + length <= len(image) and length <= memory, "Invalid program segment")
    names = sections[strings]
    require(names[1] == 3 and names[4] + names[5] <= sh, "Invalid section name table")
    table = {}
    spans = []
    for index, (start, kind, attrs, addr, pos, size, link, _, _, stride) in enumerate(sections):
        if not index or kind == 8 or not size:
            continue
        require(ph + phnum * 32 <= pos and pos + size <= sh, "Invalid section bounds")
        spans.append((pos, pos + size))
        end = image.find(b"\0", names[4] + start, names[4] + min(names[5], start + 128))
        require(end >= 0, "Invalid section name")
        name = image[names[4] + start:end]
        require(name not in table, "Duplicate ELF section")
        table[name] = index
    spans.sort()
    require(all(a[1] <= b[0] for a, b in zip(spans, spans[1:])), "Overlapping sections")
    require({b".rodata", b".text", b".symtab", b".strtab", b".dynstr", b".interp"} <= table.keys(),
            "Required ELF metadata missing")
    for name in (b".rodata", b".text"):
        _, kind, attrs, addr, pos, size, *_ = sections[table[name]]
        require(kind == 1 and attrs == (2 if name == b".rodata" else 6), "Unexpected section flags")
        require(sum(t == 1 and b <= pos and pos + size <= b+n and v + pos-b == addr and f == 5
                    for t, b, v, _, n, _, f, _ in segments) == 1, "Invalid ELF load mapping")
        if name == b".text":
            require(addr <= entry < addr + size, "Invalid program entry")
    def block(name):
        pos, size = sections[table[name]][4:6]
        return image[pos:pos + size]
    require(block(b".interp") == b"/lib/ld-linux-armhf.so.3\0", "Unexpected ELF interpreter")
    dynamic = block(b".dynstr")
    require(all(label in dynamic for label in (b"libQt5Quick.so.5\0", b"libQt5Core.so.5\0",
                                               b"libQt5Qml.so.5\0", b"QTranslator4load")),
            "Missing native Qt 5 dependencies")
    ro = table[b".rodata"]
    _, _, _, addr, pos, size, *_ = sections[ro]
    _, kind, _, _, syms, length, link, _, _, stride = sections[table[b".symtab"]]
    require(kind == 2 and link == table[b".strtab"] and stride == 16 and length % 16 == 0
            and sections[link][1] == 3, "Invalid ELF symbol table")
    symbols = block(b".strtab")
    arrays = []
    labels = (b"_ZL18qt_resource_struct", b"_ZL16qt_resource_name", b"_ZL16qt_resource_data")
    for offset in range(syms, syms + length, 16):
        name, value, count, info, _, section = struct.unpack_from("<IIIBBH", image, offset)
        if not symbols.startswith(labels, name):
            continue
        require(section == ro and info == 1 and 0 < count <= size and addr <= value
                and value + count <= addr + size, "Invalid RCC symbol")
        key = symbols[name:name + 24].split(b"\0")[0]
        require(key in labels, "Unexpected RCC symbol name")
        arrays.append((pos + value - addr, count, labels.index(key)))
    arrays.sort()
    require([a[2] for a in arrays] == [0, 1, 2] * 4
            and all(a[0]+a[1] <= b[0] for a, b in zip(arrays, arrays[1:])), "Unsupported RCC layout")
    native = image[pos:arrays[0][0]]
    require(all(x in native for x in (b"\0CGS1\0", b"\0Qingping\0", b"\0SnowApp\0", b"\0Qing.Snow\0")),
            "Not a CGS1 SnowApp")
    trio = b":/LANG_SC.qm\0\0\0\0:/LANG_TC.qm\0\0\0\0" + OLD_PATH + b"\0"
    require(native.count(trio) == 1 and image.count(OLD_PATH) == 1 and NEW_PATH not in image,
            "Ambiguous or modified language path")
    return pos + native.index(OLD_PATH), arrays


def _bundle(image, arrays, files):
    (tree, tree_size, _), (names, name_size, _), (data, data_size, _) = arrays
    count = tree_size // 22
    require(tree_size % 22 == 0 and 1 < count <= 4096, "Unexpected RCC table size")
    labels = {}
    p = 0
    while p < name_size:
        length = struct.unpack_from(">H", image, names + p)[0]
        end = p + 6 + 2 * length
        require(0 < length <= 255 and end <= name_size, "Invalid RCC label size")
        label = image[names + p + 6:names + end].decode("utf-16-be")
        require(label not in (".", "..") and not any(c in label for c in "/\\\0"), "Invalid RCC label")
        labels[p] = label
        p = end
    pending = [(0, "")]
    seen = {0}
    spans = []
    while pending:
        i, parent = pending.pop()
        node = tree + 22 * i
        name, flag, value, offset = struct.unpack_from(">IHII", image, node)
        require(name in labels and flag in (0, 1, 2), "Unknown RCC record")
        require(i or (flag == 2 and name == 0), "Invalid RCC root")
        full = parent + "/" + labels[name] if i else ""
        require(len(full) <= 1024, "Excessive RCC nesting")
        if flag == 2:
            require(value and offset + value <= count, "Invalid RCC children")
            for child in range(offset, offset + value):
                require(child not in seen, "RCC cycle or duplicate reference")
                pending.append((child, full))
                seen.add(child)
        else:
            require(value == 1 and full not in files and offset + 4 <= data_size, "Ambiguous RCC file")
            stored = struct.unpack_from(">I", image, data + offset)[0]
            require(offset + 4 + stored <= data_size, "Invalid RCC extent")
            spans.append((offset, offset + 4 + stored))
            files[full] = Slot(data + offset, stored, node + 14, bool(flag))
    spans.sort()
    require(len(seen) == count and spans and spans[0][0] == 0 and spans[-1][1] == data_size
            and all(a[1] == b[0] for a, b in zip(spans, spans[1:])), "Inconsistent RCC extents")


def discover(image: bytes) -> tuple[int, dict[str, Slot], Slot]:
    """Reject missing, ambiguous or changed translation and UI components."""
    location, arrays = _elf(image)
    files = {}
    for index in range(0, len(arrays), 3):
        _bundle(image, arrays[index:index+3], files)
    require(PAGES.keys() <= files.keys() and "/LANG_US.qm" in files, "Missing CGS1 resources")
    for name, fingerprint in PAGES.items():
        require(sha256(files[name].read(image, stock=True)).hexdigest() == fingerprint,
                f"Incompatible source page: {name}")
    return location, {key: files[key] for key in PAGES}, files["/LANG_US.qm"]
