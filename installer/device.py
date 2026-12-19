"""ADB transport. Keep the vendor shell's raw responses out of logs and dialogs."""
from contextlib import suppress
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

from builder import STOCK_SHA256
from .config import Options, SetupError, checked_feeds
from .package import ROOT, LOADER, digest, assemble

BASE = "/data/custom/cgs1-setup"
APP = "/data/bin/SnowApp"
STOCK = BASE + "/stock/SnowApp"
MARKER = "CGS1-USB-SETUP-1"
OK = "__CGS1_OK__"
LOCK = "/tmp/cgs1-setup.lock"
ADB_URL = "https://developer.android.com/tools/releases/platform-tools"


def find_adb():
    exe = "adb.exe" if os.name == "nt" else "adb"
    home = Path(sys.executable).parent if getattr(sys, "frozen", False) else ROOT
    locations = [home / "platform-tools" / exe, home / exe]
    for name in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        if os.getenv(name):
            locations.append(Path(os.environ[name]) / "platform-tools" / exe)
    if os.getenv("LOCALAPPDATA"):
        locations.append(Path(os.environ["LOCALAPPDATA"]) / "Android" / "Sdk" / "platform-tools" / exe)
    return next((str(path) for path in locations if path.is_file()), shutil.which(exe))


@dataclass(frozen=True)
class Status:
    installed: str
    managed: bool
    has_backup: bool
    has_key: bool
    has_location: bool
    free_kb: int


class Device:
    def __init__(self, adb=None):
        self.adb = adb or find_adb()
        if not self.adb:
            raise SetupError("ADB не найден. Распакуйте Platform Tools рядом с программой или укажите путь к adb.")
        self.serial = None
        # The device selector must resolve to one USB transport. No network ADB.
        serial = self.run("get-serialno", timeout=12)
        if not re.fullmatch(r"[a-zA-Z0-9._-]{3,128}", serial) or serial == "unknown":
            raise SetupError("Подключите один CGS1 по USB и включите Adbd Debugging.")
        self.serial = serial

    def run(self, *args, timeout=60):
        selector = ["-s", self.serial] if self.serial else ["-d"]
        try:
            result = subprocess.run([self.adb, *selector, *map(str, args)], capture_output=True,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), timeout=timeout)
        except (OSError, subprocess.TimeoutExpired):
            raise SetupError("ADB не ответил. Проверьте путь к программе и подключение по USB.") from None
        if result.returncode:
            raise SetupError("Нет связи с CGS1. Проверьте кабель и Adbd Debugging. Оставьте одно USB-устройство ADB.")
        return result.stdout.decode("utf-8", "replace").replace("\r", "").strip()

    def shell(self, script, timeout=45):
        # This version of adbd can return exit code zero for a failed shell script.
        answer = self.run("shell", "set -e; " + script + "; echo " + OK, timeout=timeout)
        if not answer.endswith(OK):
            raise SetupError("Команда на приборе не завершилась. Проверьте совместимость и повторите проверку.")
        return answer[:-len(OK)].strip()

    def inspect(self):
        try:
            reply = self.shell(
                'test "$(id -u)" = 0; test "$(uname -m)" = armv7l; '
                'test -x /usr/bin/node; test -r /data/etc/setting.ini; '
                'for t in sha256sum tar awk readlink curl flock; do command -v "$t" >/dev/null; done; '
                f'sha256sum {APP} | cut -d " " -f 1; '
                "df -k /data | awk 'END {print $(NF-2)}'; "
                f'if [ -e {BASE} ] || [ -L {BASE} ]; then test ! -L {BASE}; cat {BASE}/owner; '
                'else echo factory; fi')
            installed, space, owner = reply.splitlines()
            space = int(space)
        except (SetupError, ValueError):
            raise SetupError("Не удалось подтвердить модель, права ADB или структуру системы CGS1.") from None
        managed = owner == MARKER
        if (owner not in ("factory", MARKER) or installed not in (STOCK_SHA256, LOADER)
                or (installed == LOADER and not managed)):
            raise SetupError("Поддерживается штатный CGS1 4.1.8_0287 или его обновление этим установщиком. Запись отменена.")
        try:
            extra = self.shell(
                f"cd /data; for m in ui weather news; do x=custom/cgs1-$m; "
                f'if [ -e "$x" ] || [ -L "$x" ]; then test "{int(managed)}" = 1; '
                f'test "$(readlink "$x")" = "{BASE}/state/$m"; fi; done; '
                f'if [ -e {STOCK} ]; then sha256sum {STOCK} | cut -d " " -f 1; else echo none; fi; '
                f'for f in key location.json; do if [ -s {BASE}/current/weather/$f ]; '
                'then echo y; else echo n; fi; done')
            backup, key, place = extra.splitlines()
        except (SetupError, ValueError):
            raise SetupError("Найдены сторонние файлы CGS1. Установщик не будет их заменять.") from None
        if backup != STOCK_SHA256 and (backup != "none" or installed == LOADER):
            raise SetupError("Копия оригинального приложения повреждена или отсутствует.")
        return Status(installed, managed, backup == STOCK_SHA256, key == "y", place == "y", space)

    def feeds(self):
        if not self.inspect().managed:
            return checked_feeds({})
        f = BASE + "/current/news/feeds.json"
        raw = self.shell(f'if [ -f {f} ]; then head -c 32769 {f}; else echo "{{}}"; fi')
        try:
            return checked_feeds(json.loads(raw))
        except (ValueError, UnicodeError):
            raise SetupError("Прибор вернул некорректный список лент.") from None

    def apply(self, options: Options | None, report):
        """Install/update or restore (None). No credentials in process arguments."""
        report("Проверяю версию, резервную копию и свободное место…")
        info = self.inspect()
        if options is None:
            if not info.managed or not info.has_backup:
                raise SetupError("Установки с резервной копией на этом приборе нет.")
        else:
            options.files()
            if options.key and not (options.place or info.has_location):
                raise SetupError("К ключу добавьте город, координаты и сдвиг UTC.")
            if options.place and not (options.key or info.has_key):
                raise SetupError("Для первой настройки погоды укажите ключ Яндекса.")
        required = 7 if options is None else 26
        if info.free_kb < required * 1024:
            raise SetupError(f"Недостаточно места в /data. Требуется не менее {required} МиБ.")
        with tempfile.TemporaryDirectory(prefix="cgs1-") as work:
            folder = Path(work)
            if options is not None:
                report("Собираю русскую и английскую версии из штатного приложения…")
                self.run("pull", STOCK if info.has_backup else APP, folder / "original")
            bundle, expected = assemble(folder, info.installed, options)
            report("Передаю пакет по USB и проверяю SHA-256…")
            self.transfer(bundle, info, report)
        report("Перезагружаю прибор. Не отсоединяйте USB…")
        self.reboot_and_check(expected, options is None)
        if options is None:
            self.clean_restored()

    def transfer(self, bundle, info, report):
        # Precreate the destination. Some vendor adbd builds fail on a new path.
        self.shell(f"mkdir {LOCK}")
        prepared = False
        try:
            # The free space may change because archives are being updated.
            check = self.inspect()
            if (check.installed, check.managed, check.has_backup) != (info.installed, info.managed, info.has_backup):
                raise SetupError("Состояние прибора изменилось. Повторите проверку.")
            if not info.managed:
                self.shell(f"umask 077; mkdir -p /data/custom; mkdir {BASE}; echo {MARKER} > {BASE}/owner")
            guard = f'cd {BASE}; test "$(cat owner)" = {MARKER}; '
            self.shell(guard + "umask 077; rm -rf pending; rm -f update.tar; touch update.tar; chmod 600 update.tar")
            prepared = True
            self.run("push", bundle, BASE + "/update.tar", timeout=120)
            self.shell(guard + 'test "$(sha256sum update.tar | cut -d " " -f 1)" = ' + digest(bundle.read_bytes())
                       + "; mkdir -m 700 pending; cd pending; tar -xf ../update.tar; rm -f ../update.tar")
            report("Применяю настройки и проверяю файлы на приборе…")
            try:
                self.shell(guard + "sh pending/apply.sh", timeout=100)
            except SetupError:
                raise SetupError("Применение не подтверждено. Проверьте ленты, соединение и состояние прибора. "
                                 "Повторите установку или выберите «Восстановить».") from None
        finally:
            with suppress(SetupError):
                if prepared:
                    self.shell(guard + "rm -f update.tar; rm -rf pending")
            with suppress(SetupError):
                self.shell(f"rmdir {LOCK}")

    def reboot_and_check(self, expected, restoring):
        # A RAM-only marker disappears on reboot even if the kernel lacks boot_id.
        token = os.urandom(8).hex()
        flag = "/tmp/cgs1-reboot-" + token
        self.shell(f"touch {flag}")
        with suppress(SetupError):
            self.run("shell", "sync; reboot", timeout=12)
        cmd = (f'test ! -f {flag}; p=$(pidof SnowApp); test -n "$p"; '
               f'test "$(sha256sum /proc/$p/exe | cut -d " " -f 1)" = {expected}; ')
        if not restoring:
            cmd += ("curl -fsS --max-time 4 http://127.0.0.1:8766/weather >/dev/null; "
                    "curl -fsS --max-time 4 http://127.0.0.1:8767/settings >/dev/null; ")
        deadline, previous = time.monotonic() + 120, None
        while time.monotonic() < deadline:
            time.sleep(3)
            try:
                pid = self.shell(cmd + 'echo "$p"', timeout=12)
                if pid.isdigit() and pid == previous:
                    return
                previous = pid
            except SetupError:
                previous = None
        raise SetupError("Запись завершена, запуск по USB подтвердить не удалось. Проверьте экран и кабель. "
                         "Повторите проверку или восстановление при включённом Adbd Debugging.")

    def clean_restored(self):
        info = self.inspect()
        if not (info.managed and info.has_backup and info.installed == STOCK_SHA256):
            raise SetupError("Запущен оригинал, очистка файлов установки не подтверждена.")
        self.shell(f'test "$(cat {BASE}/owner)" = {MARKER}; '
                   'for m in ui weather news; do x=/data/custom/cgs1-$m; '
                   f'if [ -L "$x" ]; then test "$(readlink "$x")" = "{BASE}/state/$m"; rm "$x"; fi; done; '
                   f'rm -rf {BASE}; sync')
