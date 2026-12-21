"""Create and verify the unpacked Suite deliverable from explicit runtime paths."""
import hashlib
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))


def release_files():
    names = {"manifest.json", "README.md", *MANIFEST["icons"].values(),
             MANIFEST["action"]["default_popup"], MANIFEST["background"]["service_worker"]}
    for scripts in MANIFEST["content_scripts"]:
        names.update(scripts["js"])
        names.update(scripts.get("css", []))
    html = (ROOT / MANIFEST["action"]["default_popup"]).read_text(encoding="utf-8")
    names.update(re.findall(r"""(?:href|src)=["']([\w./-]+\.(?:js|css|png|svg))["']""", html))
    for folder in ["background", "shared"]:
        names.update(p.relative_to(ROOT).as_posix() for p in (ROOT / folder).glob("*.js"))
    for name in names:
        path = (ROOT / name).resolve()
        if not path.is_file() or ROOT not in path.parents or name.startswith(("dist/", "tests/")):
            raise ValueError(name)
    return sorted(names)


def build():
    destination = ROOT / "dist"
    destination.mkdir(exist_ok=True)
    version = MANIFEST["version"]
    target = destination / f"chaoxing-beta_v{version}.zip"
    files = release_files()
    with NamedTemporaryFile(dir=destination, delete=False) as tmp:
        candidate = Path(tmp.name)
    try:
        with ZipFile(candidate, "w") as archive:
            for name in files:
                entry = ZipInfo(name)
                entry.compress_type = ZIP_DEFLATED
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, (ROOT / name).read_bytes(), compresslevel=9)
        with ZipFile(candidate) as archive:
            assert archive.testzip() is None and archive.namelist() == files
            for name in files:
                assert archive.read(name) == (ROOT / name).read_bytes(), name
        digest = hashlib.sha256(candidate.read_bytes()).hexdigest()
        os.replace(candidate, target)
        target.with_suffix(".zip.sha256").write_text(f"{digest}  {target.name}\n", encoding="ascii", newline="\n")
        print(target, len(files), digest)
    finally:
        candidate.unlink(missing_ok=True)


if __name__ == "__main__":
    build()
