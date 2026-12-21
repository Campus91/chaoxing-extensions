"""Build a reproducible Flash extension ZIP from an explicit runtime file list."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
RELEASE_FILES = (
    "README.md",
    "content.css",
    "content.js",
    "features.js",
    "inject/patch-main.js",
    "manifest.json",
    "panel.js",
    "popup.html",
    "popup.js",
    "shared/settings.js",
    "worker.js",
)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", type=Path, default=ROOT / "dist")
    args = parser.parse_args()
    version = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]
    args.output_dir.mkdir(parents=True, exist_ok=True)
    target = args.output_dir / f"chaoxing-guard-flash_v{version}.zip"
    with ZipFile(target, "w") as archive:
        for relative in RELEASE_FILES:
            entry = ZipInfo(relative)
            entry.compress_type = ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, (ROOT / relative).read_bytes(), compresslevel=9)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    target.with_suffix(".zip.sha256").write_text(f"{digest}  {target.name}\n", encoding="ascii", newline="\n")
    print(f"{target}\nSHA-256 {digest}")


if __name__ == "__main__":
    main()
