"""Exercise an in-place upgrade from the old unpacked extension and profile."""
import argparse
from contextlib import ExitStack
from io import BytesIO
from pathlib import Path
from subprocess import check_output
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright
from browser import PLAYER, launch, setup_routes
from package import RELEASE_FILES, ROOT


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--zip", type=Path)
    args = parser.parse_args()
    with ExitStack() as stack:
        temp = Path(stack.enter_context(TemporaryDirectory(prefix="flash-upgrade-")))
        extension, profile = temp / "versioned-install", temp / "profile"
        archive = check_output(["git", "archive", "--format=zip", "8a91e1f:chaoxing-guard-flash"], cwd=ROOT.parent)
        with ZipFile(BytesIO(archive)) as old:
            old.extractall(extension)
        pw = stack.enter_context(sync_playwright())
        with ExitStack() as old_run:
            previous = pw.chromium.launch_persistent_context(
                profile, channel="msedge", headless=True, offline=True,
                args=["--disable-extensions-except=" + str(extension), "--load-extension=" + str(extension),
                      "--disable-background-networking"],
            )
            old_run.callback(previous.close)
            setup_routes(previous)
            page = previous.pages[0]
            page.goto(PLAYER)
            page.locator("#cxfConfirm").uncheck()
            page.locator("#cxfInterval").select_option("10")
            page.locator("#cxfEnabled").uncheck()
            page.reload()
            expect(page.locator("#cxfEnabled")).not_to_be_checked()
            expect(page.locator("#cxfConfirm")).not_to_be_checked()
            expect(page.locator("#cxfInterval")).to_have_value("10")
        if args.zip:
            with ZipFile(args.zip) as new:
                new.extractall(extension)
        else:
            for relative in RELEASE_FILES:
                target = extension / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes((ROOT / relative).read_bytes())
        _, page, worker = launch(pw, profile, "msedge", extension, stack)
        page.goto(PLAYER)
        expect(page.locator("[name=enabled]")).not_to_be_checked()
        expect(page.locator("[name=autoConfirm]")).not_to_be_checked()
        expect(page.locator("[name=mouseInterval]")).to_have_value("10")
        assert page.evaluate("fixture.early === false && !Object.hasOwn(document,'hidden')")
        settings = worker.evaluate("async () => (await chrome.storage.local.get('cx_flash_settings')).cx_flash_settings")
        assert settings["enabled"] is False and settings["autoConfirm"] is False and settings["mouseInterval"] == 10
        print("In-place v0.1.0 upgrade: saved switches and interval preserved; disabled startup clean")


if __name__ == "__main__":
    main()
