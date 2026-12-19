"""Build the CGS1 user interface locally. No connection to a device is made."""

import argparse
import json
from pathlib import Path

from . import build


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True, help="Original SnowApp, CGS1 4.1.8_0287")
    parser.add_argument("--output-dir", type=Path, required=True, help="New or empty private directory")
    args = parser.parse_args()
    try:
        hashes = build(args.source, args.output_dir)
    except (ValueError, OSError) as exc:
        parser.exit(1, f"Build failed: {exc}\n")
    print(json.dumps(hashes, indent=2))


if __name__ == "__main__":
    main()
