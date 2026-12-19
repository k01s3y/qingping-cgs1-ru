"""Run offline tests and package checks. Does not connect to a real device."""
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
os.environ["PYTHONDONTWRITEBYTECODE"] = "1"


def run(*cmd):
    subprocess.run(cmd, check=True)


run(sys.executable, "-B", "-c", "from installer.package import check_resources; check_resources()")
run(sys.executable, "-B", "-m", "unittest", "-v", "builder.test_builder")
run(sys.executable, "-B", "-m", "unittest", "discover", "-v", "-s", "tests")
for folder in ("news", "weather"):
    for test in sorted(Path(folder).glob("test-*.js")):
        run("node", str(test))
run("node", "news/feed-config.js", "news/feeds.example.json")
