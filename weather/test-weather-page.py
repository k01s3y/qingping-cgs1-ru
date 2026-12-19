"""Qt 5 smoke test. Uses synthetic data and a loopback-only HTTP fixture."""
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        assert self.path == '/weather'
        body = json.dumps(dict(schema_version=1, ok=False, error_code='setup_key',
                               location=None, current=None, hourly=[])).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


HARNESS = """
import QtQuick 2.0
Rectangle {
    width: 720; height: 720
    YandexWeatherPage {
        id: page
        isRU: true
        endpoint: "http://127.0.0.1:PORT/weather"
    }
    function check(ok, label) { if (!ok) throw new Error(label); }
    function testPage() {
        check(page.payload.error_code === "setup_key", "loopback response")
        check(page.setupText().indexOf("ключ") >= 0, "Russian setup")
        page.isRU = false
        check(page.setupText().indexOf("key") >= 0, "English setup")
        var loc = {name_ru:"Демо", name_en:"Demo", utc_offset_seconds:19800}
        page.payload = {ok:false, location:loc, error_code:"waiting_slot", next_attempt_at:3600}
        page.refreshClock(true)
        check(page.setupText().indexOf("06:30") >= 0, "offset in schedule")
        var rows = []
        for (var i = 0; i < 48; i++)
            rows.push({time:page.currentHour + 3600*i, temp_c:10, short_ru:"Ясно", short_en:"Clear"})
        page.payload = {ok:true, location:loc, updated_at:page.currentHour, hourly:rows,
                        current:{temp_c:9, wind_ms:1.2, condition_ru:"Ясно", condition_en:"Clear"}}
        check(page.hours.length > 0 && page.hours.length <= 24, "today")
        check(page.conditionText() === "Clear" && page.cityText() === "Demo", "English labels")
        page.selectedDay = 1
        check(page.hours.length === 24, "tomorrow")
        page.isRU = true
        check(page.cityText() === "Демо" && page.conditionText() === "Ясно", "Russian labels")
        check(page.hours[0].short_ru === "Ясно" && page.windText(1.2) === "1,2 м/с", "fallback")
        check(page.localIcon("https://example.invalid/fixture.png") === "", "external icons")
        console.log("PASS: offline weather page")
    }
    Timer {
        running: true; repeat: true; interval: 80
        onTriggered: {
            if (page.loading) return
            stop()
            try { testPage() } catch (e) { console.log("FAIL:", e.message) }
            Qt.quit()
        }
    }
}
"""

if __name__ == '__main__':
    with TemporaryDirectory() as tmp, HTTPServer(('127.0.0.1', 0), Fixture) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        shutil.copyfile(Path(__file__).with_name('YandexWeatherPage.qml'), Path(tmp) / 'YandexWeatherPage.qml')
        harness = Path(tmp) / 'Harness.qml'
        harness.write_text(HARNESS.replace('PORT', str(server.server_port)), encoding='utf-8')
        env = dict(os.environ, QT_QPA_PLATFORM='offscreen', QT_QUICK_BACKEND='software')
        try:
            run = subprocess.run(['qmlscene', str(harness)], env=env, timeout=12, text=True,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        finally:
            server.shutdown()
        print(run.stdout.strip())
        if run.returncode or 'PASS: offline weather page' not in run.stdout or 'YandexWeatherPage.qml:' in run.stdout:
            raise SystemExit(1)
