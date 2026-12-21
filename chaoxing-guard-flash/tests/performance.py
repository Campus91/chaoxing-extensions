"""Compare per-document timer callbacks, DOM queries and messages in temporary copies."""
from contextlib import ExitStack
from io import BytesIO
from pathlib import Path
import re
import subprocess
import tempfile
from zipfile import ZipFile

from playwright.sync_api import sync_playwright
from browser import COURSE, HOST, PLAYER, setup_routes
from package import RELEASE_FILES, ROOT

METER = """
const meter = {timers: 0, queries: 0, messages: 0};
const meterSetTimeout = (fn, ms) => window.setTimeout(() => { meter.timers++; fn(); }, ms);
const meterSetInterval = (fn, ms) => window.setInterval(() => { meter.timers++; fn(); }, ms);
const meterQuery = (selector) => { meter.queries++; return document.querySelectorAll(selector); };
const meterPost = (data, target) => { meter.messages++; return window.postMessage(data, target); };
const meterSend = (data) => { meter.messages++; return chrome.runtime.sendMessage(data); };
window.addEventListener('fixture:counts', () => {
  const root = document.documentElement;
  const out = JSON.parse(root.dataset.meter || '{"timers":0,"queries":0,"messages":0}');
  for (const name of Object.keys(meter)) out[name] += meter[name];
  root.dataset.meter = JSON.stringify(out);
});
"""


def instrument(path):
    text = path.read_text(encoding="utf-8")
    for before, after in [
        (r"\bsetTimeout\(", "meterSetTimeout("),
        (r"\bsetInterval\(", "meterSetInterval("),
        (r"\bdocument\.querySelectorAll\(", "meterQuery("),
        (r"\bwindow\.postMessage\(", "meterPost("),
        (r"\bw\.postMessage\(", "(meter.messages++, w.postMessage.bind(w))("),
        (r"\bchrome\.runtime\.sendMessage\(", "meterSend("),
    ]:
        text = re.sub(before, after, text)
    text = text.replace("'use strict';", "'use strict';\n" + METER, 1)
    path.write_text(text, encoding="utf-8")


def measure(cases):
    results = {}
    for name, page in cases.items():
        total = dict(timers=0, queries=0, messages=0)
        for frame in page.frames:
            stats = frame.evaluate("""() => {
              delete document.documentElement.dataset.meter;
              window.dispatchEvent(new Event('fixture:counts'));
              return JSON.parse(document.documentElement.dataset.meter || '{}');
            }""")
            for key in total:
                total[key] += stats.get(key, 0)
        results[name] = total
    return results


def main():
    with ExitStack() as stack:
        tmp = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="flash-perf-")))
        old, new = tmp / "old", tmp / "new"
        archive = subprocess.check_output(["git", "archive", "--format=zip", "8a91e1f:chaoxing-guard-flash"], cwd=ROOT.parent)
        with ZipFile(BytesIO(archive)) as package:
            package.extractall(old)
        for relative in RELEASE_FILES:
            target = new / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((ROOT / relative).read_bytes())
        pw = stack.enter_context(sync_playwright())
        runs = []
        for source in (old, new):
            for rel in ["inject/patch-main.js", "content.js", "features.js"]:
                target = source / rel
                if target.is_file():
                    instrument(target)
            ctx = pw.chromium.launch_persistent_context(tmp / (source.name + "-profile"),
                channel="msedge", headless=True, offline=True,
                args=["--disable-extensions-except=" + str(source), "--load-extension=" + str(source),
                      "--disable-background-networking", "--disable-background-timer-throttling"])
            stack.callback(ctx.close)
            setup_routes(ctx)

            def fixture(route):
                body = "<!doctype html><meta charset=utf-8><main id=area></main>"
                if "/busy" in route.request.url:
                    body += "<script>setInterval(()=>area.replaceChildren(document.createElement('span')),100)</script>"
                route.fulfill(status=200, content_type="text/html", body=body)

            ctx.route(HOST + "/bench/**", fixture)
            cases = {}
            for name, url in [("empty", HOST + "/bench/empty"), ("course", COURSE), ("busy", HOST + "/bench/busy")]:
                page = ctx.new_page()
                page.goto(url)
                cases[name] = page
            runs.append((source.name, cases))
        assert runs[0][1]["course"].evaluate("!!window.__CXF_PATCH__"), "Original extension did not load"
        assert runs[1][1]["course"].locator("#cxfPanel").count() == 1, "New extension did not load"
        starts = {name: measure(cases) for name, cases in runs}
        runs[-1][1]["course"].wait_for_timeout(60_000)
        for name, cases in runs:
            end = measure(cases)
            print(name, {case: {key: value - starts[name][case][key] for key, value in counts.items()}
                         for case, counts in end.items()}, flush=True)


if __name__ == "__main__":
    main()
