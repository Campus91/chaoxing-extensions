"""Offline MV3 regression against an unpacked directory or candidate ZIP."""
import argparse
import contextlib
import re
import json
import os
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
HOST = "https://mooc1.chaoxing.com"
COURSE = HOST + "/mycourse/studentstudy"
PLAYER = HOST + "/ananas/modules/video/index.html"
PLAYER_HTML = """<!doctype html><meta charset="utf-8"><script>
window.fixture = {early: Object.hasOwn(document, 'hidden'), blur: 0, activity: 0, ordinary: 0, prompts: 0};
window.addEventListener('blur', () => fixture.blur++);
document.addEventListener('mousemove', e => { if (!e.isTrusted) fixture.activity++; });
</script>
<style>video { width: 280px; height: 125px; } dialog { padding: 20px; }</style>
<video muted playsinline></video>
<button id="start" type="button">开始</button>
<button id="pause" type="button">暂停</button>
<main><h2>检测设备</h2><section><div><div><button id="ordinary">确定</button></div></div></section></main>
<dialog><div id="reason"></div><button type="button" id="continue">继续播放</button>
<button type="button" id="extra" hidden>其他操作</button></dialog>
<script>
const video = document.querySelector('video');
const canvas = document.createElement('canvas');
canvas.width = 60; canvas.height = 30;
const ctx = canvas.getContext('2d');
window.animate = () => { ctx.fillStyle = 'red'; ctx.fillRect(0,0,60,30); requestAnimationFrame(animate); };
requestAnimationFrame(animate);
video.srcObject = canvas.captureStream(15);
document.querySelector('#start').onclick = () => video.play();
document.querySelector('#pause').onclick = () => video.pause();
document.querySelector('#ordinary').onclick = () => fixture.ordinary++;
document.querySelector('#continue').onclick = () => {
    fixture.prompts++; document.querySelector('dialog').close();
};
window.promptPause = (text, extra = false) => {
    video.pause();
    document.querySelector('#reason').textContent = text;
    document.querySelector('#extra').hidden = !extra;
    document.querySelector('dialog').showModal();
};
</script>"""
COURSE_HTML = """<!doctype html><meta charset="utf-8">
<iframe id="a" src="/ananas/modules/video/index.html?a"></iframe>
<iframe id="b" src="/ananas/modules/video/index.html?b"></iframe>
<iframe id="nested" src="/ananas/modules/video/index.html?outer"></iframe>"""
KNOWN = "视频播放已暂停，请点击继续播放。"


def setup_routes(context):
    def serve(route):
        url = route.request.url
        if url.startswith(COURSE):
            return route.fulfill(status=200, content_type="text/html", body=COURSE_HTML)
        if url == PLAYER + "?outer":
            inner = '<iframe id="inner" src="/ananas/modules/video/index.html?inner"></iframe>'
            return route.fulfill(status=200, content_type="text/html", body=inner)
        if url.startswith(PLAYER):
            return route.fulfill(status=200, content_type="text/html", body=PLAYER_HTML)
        if url.startswith(HOST + "/exam"):
            return route.fulfill(status=200, content_type="text/html", body=PLAYER_HTML)
        route.abort()
    context.route(re.compile(r"^https?://"), serve)


def launch(pw, profile, channel, unpacked, stack):
    worker_id = None
    if channel == "chrome":
        candidates = [
            Path(os.environ.get(name, "")) / "Google/Chrome/Application/chrome.exe"
            for name in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")
        ]
        binary = next((path for path in candidates if path.is_file()), None)
        if not binary:
            raise RuntimeError("Cannot find a local Chrome installation")
        process = stack.enter_context(subprocess.Popen(
            ["node", str(ROOT / "tests/chrome.cjs"), str(binary), str(profile), str(unpacked)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
        ))

        def stop_chrome():
            process.stdin.close()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.terminate()
                process.wait(timeout=5)

        stack.callback(stop_chrome)
        result = json.loads(process.stdout.readline())
        if "error" in result:
            raise RuntimeError(result["error"])
        worker_id = result['id']
        browser = pw.chromium.connect_over_cdp(result["endpoint"])
        context = browser.contexts[0]
        context.set_offline(True)
        stack.callback(browser.close)
    else:
        args = ["--disable-background-networking", "--disable-sync", "--no-first-run",
                "--disable-extensions-except=" + str(unpacked), "--load-extension=" + str(unpacked)]
        context = pw.chromium.launch_persistent_context(profile, channel=channel, headless=True, args=args, offline=True)
        stack.callback(context.close)
    page = context.pages[0] if context.pages else context.new_page()
    def is_flash(worker):
        return worker.url.startswith("chrome-extension://") and worker.url.endswith("/worker.js") and (
            not worker_id or worker.url == f"chrome-extension://{worker_id}/worker.js"
        )
    worker = next((worker for worker in context.service_workers if is_flash(worker)), None)
    if worker is None:
        worker = context.wait_for_event("serviceworker", predicate=is_flash, timeout=7500)
    setup_routes(context)
    return context, page, worker


def run(context, page, worker):
    errors = []
    context.on("page", lambda tab: tab.on("pageerror", lambda error: errors.append(str(error))))
    page.on("pageerror", lambda error: errors.append(str(error)))
    extension = worker.url.rsplit("/", 1)[0]
    print(context.new_cdp_session(page).send("Browser.getVersion")["product"], flush=True)

    def set_fields(**fields):
        worker.evaluate("""async fields => {
          const key = 'cx_flash_settings';
          const old = (await chrome.storage.local.get(key))[key];
          await chrome.storage.local.set({[key]: {...old, ...fields}});
        }""", fields)

    def tally(tab):
        return int(tab.locator(".cxf-stat").inner_text().split(" · ")[0].split()[-1])

    set_fields(enabled=False, mouseSim=True, mouseInterval=2, autoConfirm=False)
    page.goto(PLAYER)
    expect(page.locator("[name=enabled]")).not_to_be_checked()
    page.wait_for_timeout(3200)
    assert page.evaluate("""() => {
      window.dispatchEvent(new Event('blur'));
      return !fixture.early && fixture.blur === 1 && !Object.hasOwn(document,'hidden') &&
        !document.querySelector('video').__cxgTracked && fixture.activity === 0 && fixture.ordinary === 0;
    }""")
    print("T01/T02: disabled startup, no input or legacy tracking", flush=True)

    popup = context.new_page()
    popup.goto(extension + "/popup.html")
    other_popup = context.new_page()
    other_popup.goto(extension + "/popup.html")
    expect(popup.locator("[name=mouseInterval]")).to_have_value("2")
    page.locator("[name=autoConfirm]").check()
    expect(popup.locator("[name=autoConfirm]")).to_be_checked()
    popup.locator("[name=mouseSim]").uncheck()
    expect(other_popup.locator("[name=mouseSim]")).not_to_be_checked()
    expect(other_popup.locator("[name=autoConfirm]")).to_be_checked()
    expect(page.locator("[name=mouseSim]")).not_to_be_checked()
    assert worker.evaluate("async () => (await chrome.storage.local.get('cx_flash_settings')).cx_flash_settings.enabled") is False
    popup.close()
    other_popup.close()
    print("T06: old field values and popup/panel synchronization", flush=True)

    set_fields(enabled=True, mouseSim=False)
    page.wait_for_function("Object.hasOwn(document,'hidden')")
    for _ in range(20):
        page.locator("[name=enabled]").uncheck()
        page.wait_for_function("!Object.hasOwn(document,'hidden')")
        page.locator("[name=enabled]").check()
        page.wait_for_function("Object.hasOwn(document,'hidden')")
    assert page.evaluate("fixture.ordinary === 0")
    collapse = page.locator(".cxf-head button")
    collapse.press("Enter")
    expect(collapse).to_have_attribute("aria-expanded", "false")
    collapse.press("Enter")
    expect(collapse).to_have_attribute("aria-expanded", "true")
    head = page.locator(".cxf-head").bounding_box()
    page.mouse.move(head["x"] + 25, head["y"] + 8)
    page.mouse.down()
    page.mouse.move(10, 30, steps=5)
    page.mouse.up()
    rect = page.locator(".cxf-head").bounding_box()
    assert 0 <= rect["x"] < head["x"]

    page.locator("#start").click()
    page.wait_for_function("!document.querySelector('video').paused")
    page.wait_for_timeout(1350)
    page.evaluate("(text) => promptPause(text)", KNOWN)
    page.wait_for_function("fixture.prompts === 1 && !document.querySelector('video').paused")
    expect(page.locator(".cxf-stat")).to_contain_text("续播 1 · 关闭提示 1")
    page.evaluate("(text) => promptPause(text)", KNOWN)
    page.wait_for_function("fixture.prompts === 2 && !document.querySelector('video').paused")
    expect(page.locator(".cxf-stat")).to_contain_text("续播 2 · 关闭提示 2")
    page.evaluate("() => promptPause('请验证是否仍在学习')")
    page.wait_for_timeout(350)
    assert page.evaluate("document.querySelector('dialog').open && fixture.prompts === 2")
    page.evaluate("document.querySelector('dialog').close()")
    page.locator("#start").click()
    page.wait_for_timeout(1350)
    page.evaluate("(text) => promptPause(text, true)", KNOWN)
    page.wait_for_timeout(350)
    assert page.evaluate("document.querySelector('dialog').open && fixture.prompts === 2")
    page.evaluate("document.querySelector('dialog').close()")
    page.locator("#start").click()
    page.locator("#pause").click()
    page.evaluate("(text) => promptPause(text)", KNOWN)
    page.wait_for_timeout(350)
    assert page.evaluate("document.querySelector('dialog').open && fixture.prompts === 2 && fixture.ordinary === 0")
    page.evaluate("document.querySelector('dialog').close()")
    print("T03/T04: approved prompt resumes, unrelated/ambiguous/manual cases stay untouched", flush=True)

    page.evaluate("history.pushState({}, '', '/exam/test')")
    expect(page.locator("#cxfPanel")).to_have_count(0)
    page.wait_for_function("!Object.hasOwn(document,'hidden')")
    page.goto(HOST + "/exam/test")
    expect(page.locator("#cxfPanel")).to_have_count(0)
    assert not page.evaluate("fixture.early")
    set_fields(mouseSim=True, mouseInterval=2)
    page.goto(COURSE)
    page.wait_for_function("Array.from(document.querySelectorAll('iframe')).filter(f=>f.id!=='nested').every(f=>f.contentWindow.fixture)")
    page.wait_for_timeout(2600)

    def frame_activity(tab):
        return sum(frame.evaluate("window.fixture?.activity || 0") for frame in tab.frames)

    assert tally(page) == frame_activity(page) >= 3, (tally(page), frame_activity(page))
    first = tally(page)
    lost = page.frame_locator("#a").locator("body").evaluate("() => fixture.activity")
    page.frame_locator("#a").locator("body").evaluate("() => location.reload()")
    page.wait_for_timeout(2500)
    assert tally(page) == frame_activity(page) + lost and tally(page) > first
    second = context.new_page()
    second.goto(COURSE)
    assert tally(second) == 0
    second.wait_for_timeout(2550)
    assert tally(second) == frame_activity(second) >= 3
    page.reload()
    assert tally(page) == 0
    print("T05: sibling and nested frames, child navigation, separate tabs and top reload", flush=True)
    assert not errors, errors


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--channel", default="msedge", choices=["msedge", "chrome"])
    parser.add_argument("--zip", type=Path)
    args = parser.parse_args()
    with contextlib.ExitStack() as stack:
        folder = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="flash-test-")))
        unpacked = ROOT
        if args.zip:
            unpacked = folder / "extension"
            with ZipFile(args.zip) as archive:
                archive.extractall(unpacked)
        pw = stack.enter_context(sync_playwright())
        context, page, worker = launch(pw, folder / "profile", args.channel, unpacked, stack)
        run(context, page, worker)


if __name__ == "__main__":
    main()
