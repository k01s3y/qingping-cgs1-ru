"""Build transport archives locally, using only an explicit runtime allowlist."""
import hashlib
import io
from pathlib import Path
import re
import struct
import tarfile
import zlib

import certifi

from builder import build, MAX_STOCK_SIZE, RU_SHA256
from .config import Options, SetupError

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = (
    "weather/weather-service.js", "weather/weather-schedule.js", "weather/YandexWeatherPage.qml",
    "weather/start-weather.sh", "weather/run-weather.sh",
    "news/news-service.js", "news/feed-config.js", "news/history-store.js",
    "news/feed-parser.js", "news/security-parser.js", "news/cve5-parser.js",
    "news/start-news.sh", "news/run-news.sh", "news/NewsPage.qml", "news/NewsBanner.qml",
    "news/vendor/sax.js", "news/vendor/LICENSE.sax-js",
)
RESOURCES = (*RUNTIME, "builder/ru.qm", "builder/launcher.sh.in",
             "installer/loader.sh", "installer/activate.sh", "installer/restore.sh")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(name):
    blob = (ROOT / name).read_bytes()
    return blob if name.endswith(".qm") else blob.replace(b"\r\n", b"\n")


def loader_bytes(original):
    if not re.fullmatch(r"[a-f0-9]{64}", original):
        raise SetupError("Не удалось проверить контрольную сумму оригинала.")
    return read("installer/loader.sh").replace(b"@STOCK@", original.encode("ascii"))


def loader_hash(original):
    return digest(loader_bytes(original))


def verify_build(folder: Path, original: str):
    """Dry run the exact same local build used for installation."""
    check_resources()
    source = folder / "original"
    if source.stat().st_size > MAX_STOCK_SIZE or digest(source.read_bytes()) != original:
        raise SetupError("Копия SnowApp на компьютере отличается от оригинала на CGS1. Проверьте подключение.")
    try:
        hashes = build(source, folder / "ui")
    except (ValueError, struct.error, zlib.error, IndexError, OverflowError):
        raise SetupError("Структура SnowApp или ресурсы интерфейса не совместимы с этой сборкой. "
                         "Запись на прибор не выполнялась.") from None
    launcher = (folder / "ui/launcher.sh").read_bytes()
    if original.encode("ascii") not in launcher or digest(launcher) != hashes["launcher.sh"]:
        raise SetupError("Не подтверждён резервный запуск штатного приложения.")
    return hashes


def check_resources():
    for name in RESOURCES:
        if not read(name):
            raise SetupError("Ресурсы установщика неполны.")
    if digest(read("builder/ru.qm")) != RU_SHA256 or b"BEGIN CERTIFICATE" not in Path(certifi.where()).read_bytes():
        raise SetupError("Повреждён языковой файл или набор корневых сертификатов.")


def write_tar(target, files):
    with tarfile.open(target, "x", format=tarfile.USTAR_FORMAT) as tar:
        for name, blob in sorted(files.items()):
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(blob), 0o600
            tar.addfile(info, io.BytesIO(blob))


def assemble(folder: Path, installed: str, options: Options | None, *, original: str):
    """options=None selects the small recovery package. Folder must be temporary."""
    loader = loader_hash(original)
    if installed not in (original, loader):
        raise SetupError("Неизвестная версия приложения.")
    files = {}
    expected = original
    if options is None:
        script = read("installer/restore.sh")
    else:
        built = folder / "ui"
        hashes = verify_build(folder, original)
        expected = hashes["SnowApp"]
        for name in ("SnowApp", "ru.qm", "en.qm"):
            files["ui/" + name] = (built / name).read_bytes()
        files.update((name, read(name)) for name in RUNTIME)
        files["news/cacert.pem"] = files["weather/cacert.pem"] = Path(certifi.where()).read_bytes()
        script = read("installer/activate.sh").replace(b"@STATIC@", " ".join(sorted(files)).encode())
        script = script.replace(b"@CLEAR@", b"1" if options.clear_weather else b"0")
        files.update(options.files())
        files["loader.sh"] = loader_bytes(original)
        files["launcher.sh"] = (built / "launcher.sh").read_bytes()
    files["apply.sh"] = (script.replace(b"@INSTALLED@", installed.encode())
                         .replace(b"@LOADER@", loader.encode()).replace(b"@STOCK@", original.encode()))
    bundle = folder / "update.tar"
    write_tar(bundle, files)
    return bundle, expected
