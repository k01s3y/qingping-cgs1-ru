"""Input validation shared by the GUI, packaging and offline tests."""
from dataclasses import dataclass, field
import json
import math
import re
from urllib.parse import urlsplit

SOURCES = {"tass": "ТАСС", "rbc": "РБК", "interfax": "Интерфакс", "nvd": "NVD", "cisa-kev": "CISA KEV"}
CHANNELS = {"general": "Новости", "security": "ИБ"}
BUILTIN_URLS = {
    "tass": "https://tass.ru/rss/v2.xml",
    "rbc": "https://rssexport.rbc.ru/rbcnews/news/30/full.rss",
    "interfax": "https://www.interfax.ru/rss",
    "cisa-kev": "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
}


class SetupError(Exception):
    """Only raise with fixed user-facing messages. Never include remote output."""


def encode(value):
    return (json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n").encode()


def label(value, length):
    return isinstance(value, str) and 0 < len(value.strip().encode("utf-16-le")) <= 2 * length and not re.search(
        r"[\x00-\x1f\x7f<>]", value)


def location(city, lat, lon, offset):
    if not label(city, 64):
        raise SetupError("Укажите название города до 64 символов без угловых скобок.")
    try:
        lat, lon = (float(x.strip().replace(",", ".")) for x in (lat, lon))
    except ValueError:
        raise SetupError("Укажите широту и долготу в десятичных градусах.") from None
    if not (math.isfinite(lat) and math.isfinite(lon) and abs(lat) <= 90 and abs(lon) <= 180):
        raise SetupError("Проверьте координаты. Широта от −90 до 90°, долгота от −180 до 180°.")
    m = re.fullmatch(r"([+-]?)([0-9]{1,2})(?::([0-5][0-9]))?", offset.strip().replace("−", "-"))
    if not m:
        raise SetupError("Укажите сдвиг относительно UTC в формате +03:00 или −05:30.")
    minutes = (int(m[2]) * 60 + int(m[3] or 0)) * (-1 if m[1] == "-" else 1)
    if not -720 <= minutes <= 840:
        raise SetupError("Сдвиг UTC должен быть от −12 до +14 часов.")
    return dict(city=city.strip(), lat=lat, lon=lon, utcOffsetMinutes=minutes)


def checked_feeds(value):
    error = SetupError("Проверьте набор лент. Можно выбрать встроенные источники и добавить до 8 своих.")
    if not isinstance(value, dict) or set(value) - {"defaults", "feeds"}:
        raise error
    defaults, feeds = value.get("defaults", list(SOURCES)), value.get("feeds", [])
    if (not isinstance(defaults, list) or not isinstance(feeds, list) or len(feeds) > 8 or
            not all(isinstance(s, str) and s in SOURCES for s in defaults) or len(defaults) != len(set(defaults))):
        raise error
    result, urls = [], {BUILTIN_URLS[key] for key in defaults if key in BUILTIN_URLS}
    for entry in feeds:
        if not isinstance(entry, dict) or set(entry) - {"name", "url", "channel"}:
            raise error
        name, url, channel = entry.get("name"), entry.get("url"), entry.get("channel", "general")
        if not label(name, 40) or not isinstance(channel, str) or channel not in CHANNELS:
            raise SetupError("Введите название ленты до 40 символов и выберите тему.")
        match = isinstance(url, str) and re.match(r"^https://([a-z0-9.-]+)(?:[/?]|$)", url, re.I | re.ASCII)
        host = match[1].lower() if match else ""
        if (not match or not re.fullmatch(r"[\x21-\x7e]{1,2048}", url) or
                re.search(r"[\\#]|%(?![\da-fA-F]{2})", url) or len(host) > 253 or "." not in host or
                not host.split(".")[-1][0:1].isalpha() or
                re.search(r"\.(?:localhost|local|internal|lan|home|home\.arpa)$", host) or
                not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part) for part in host.split("."))):
            raise SetupError("Нужен публичный HTTPS-адрес RSS или Atom без логина, порта, IP и фрагмента.")
        parts = urlsplit(url)
        canonical = parts._replace(scheme="https", netloc=host, path=parts.path or "/").geturl()
        if canonical in urls:
            raise SetupError("Такая лента уже добавлена или включена в стандартном списке.")
        urls.add(canonical)
        result.append(dict(name=name.strip(), url=url, channel=channel))
    return dict(defaults=defaults, feeds=result)


@dataclass(frozen=True, repr=False)
class Options:
    key: str = field(default="", repr=False)
    place: dict | None = None
    sources: dict | None = None
    clear_weather: bool = False

    def files(self):
        out = {}
        if self.clear_weather and (self.key or self.place):
            raise SetupError("Снимите отметку об удалении погоды перед вводом новых настроек.")
        if self.key:
            if not re.fullmatch(r"[\x21-\x7e]{1,512}", self.key):
                raise SetupError("Ключ должен состоять из печатных латинских символов без пробелов.")
            out["weather/key"] = (self.key + "\n").encode("ascii")
        if self.place:
            out["weather/location.json"] = encode(self.place)
        if self.sources is not None:
            out["news/feeds.json"] = encode(checked_feeds(self.sources))
        return out
