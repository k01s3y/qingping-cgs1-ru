import json
import unittest
from unittest.mock import patch
from installer.config import SOURCES, Options, SetupError, checked_feeds, location
from installer.device import Device


class ConfigTest(unittest.TestCase):
    def test_defaults_leave_saved_settings_on_device(self):
        self.assertEqual(Options().files(), {})
        self.assertEqual(checked_feeds({}), {"defaults": list(SOURCES), "feeds": []})
        self.assertEqual(checked_feeds({"defaults": []})["defaults"], [])
        self.assertEqual(json.loads(Options(sources={"defaults": []}).files()["news/feeds.json"])["defaults"], [])

    def test_coordinates(self):
        place = location("Demo", "12,25", "-56.125", "−03:30")
        self.assertEqual(place, dict(city="Demo", lat=12.25, lon=-56.125, utcOffsetMinutes=-210))
        for args in (("", "1", "2", "0"), ("a", "nan", "1", "0"),
                     ("a", "90.1", "1", "0"), ("a", "1", "2", "+14:30")):
            with self.assertRaises(SetupError):
                location(*args)

    def test_credentials(self):
        secret = "EXAMPLE-TEST-ONLY"
        opts = Options(secret)
        self.assertNotIn(secret, repr(opts))
        self.assertEqual(opts.files(), {"weather/key": (secret + "\n").encode()})
        with self.assertRaises(SetupError):
            Options("example\nvalue").files()
        with self.assertRaises(SetupError):
            Options(secret, clear_weather=True).files()

    def test_sources(self):
        def custom(*urls):
            return checked_feeds({"feeds": [dict(name="Example", url=u) for u in urls]})
        for url in ["http://example.org", "https://127.0.0.1/feed", "https://example.local/",
                    "https://example.org:8080/", "https://login@example.org/", "https://TASS.ru/rss/v2.xml"]:
            with self.assertRaises(SetupError):
                custom(url)
        with self.assertRaises(SetupError):
            custom("https://example.org", "https://EXAMPLE.org/")
        self.assertEqual(len(custom(*[f"https://example.org/{i}" for i in range(8)])["feeds"]), 8)
        with self.assertRaises(SetupError):
            custom(*[f"https://example.org/{i}" for i in range(9)])

    def test_adb_failure_does_not_expose_output(self):
        with patch("installer.device.subprocess.run") as run:
            run.return_value.returncode = 1
            run.return_value.stderr = b"private"
            with self.assertRaises(SetupError) as error:
                Device("not-a-real-adb")
            self.assertNotIn("private", str(error.exception))
            self.assertEqual(run.call_args.args[0][1:], ["-d", "get-serialno"])
