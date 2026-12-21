"""Count timer callbacks and full-document queries inside isolated test copies."""
import argparse
import contextlib
import io
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

from browser import BASELINE, COURSE, HOST, ROOT, SEED, popup_for, setup_routes
from package import release_files

METER = r"""
(() => {
  const totals = [0, 0];
  for (const key of ['setTimeout', 'setInterval']) {
    const original = window[key];
    window[key] = function (cb, delay, ...args) {
      if (typeof cb !== 'function') return original.call(this, cb, delay, ...args);
      return original.call(this, function (...values) {
        totals[0]++;
        return cb.apply(this, values);
      }, delay, ...args);
    };
  }
  const original = Document.prototype.querySelectorAll;
  Document.prototype.querySelectorAll = function (selector) {
    totals[1]++;
    return original.call(this, selector);
  };
  window.addEventListener('suite:read-test-counters', () => {
    document.documentElement.setAttribute('data-totals-__WORLD__', JSON.stringify(totals));
  });
})();
"""


def inject(source):
    for world, name in (("page", "inject/patch-main.js"), ("isolated", "content.js")):
        path = source / name
        script = path.read_text(encoding="utf-8")
        path.write_text(METER.replace("__WORLD__", world) + script, encoding="utf-8")


def sample(pages):
    results = {}
    for name, page in pages.items():
        total = [0, 0]
        for frame in page.frames:
            counters = frame.evaluate("""() => {
              window.dispatchEvent(new Event('suite:read-test-counters'));
              return ['isolated', 'page'].map(name =>
                JSON.parse(document.documentElement.getAttribute('data-totals-' + name) || '[0,0]'));
            }""")
            for values in counters:
                total = [a + b for a, b in zip(total, values)]
        results[name] = total
    return results


def test_context(pw, base, stack, source, old):
    inject(source)
    context = pw.chromium.launch_persistent_context(base / (source.name + "-profile"),
        channel="msedge", headless=True, offline=True,
        args=["--disable-background-networking", "--disable-background-timer-throttling",
              "--disable-extensions-except=" + str(source), "--load-extension=" + str(source)])
    stack.callback(context.close)
    worker = next((w for w in context.service_workers if w.url.endswith("/background.js")), None)
    if worker is None:
        worker = context.wait_for_event("serviceworker", predicate=lambda w: w.url.endswith("/background.js"))
    setup_routes(context, worker, static_video=True)
    if old:
        worker.evaluate("async s=>chrome.storage.local.set({cx_suite_settings:s})",
                        {**SEED, "aiApiKey": "", "enabled": True, "modQuiz": False,
                         "mouseInterval": 4, "speed": 1, "muted": True, "autoNextMode": "off"})
    else:
        popup = popup_for(context, worker)
        for key in ["modQuiz", "autoPlay"]:
            popup.locator("#" + key).evaluate("e=>{const d=e.closest('details');if(d)d.open=true}")
            popup.locator("#" + key).uncheck()
        popup.wait_for_timeout(200)
        popup.close()
    cases = {}
    for name, url in [("ordinary", HOST + "/unrelated"), ("course", COURSE), ("busy", HOST + "/news")]:
        page = context.new_page()
        page.goto(url)
        if name == "busy":
            page.evaluate("""() => {
              const el = document.body.appendChild(document.createElement('div'));
              // Animate the fixture using rAF, independently of the measured timers.
              let last = 0;
              function render(time) {
                if (time - last >= 100) {
                  last = time;
                  el.replaceChildren(document.createElement('span'));
                }
                requestAnimationFrame(render);
              }
              requestAnimationFrame(render);
            }""")
        cases[name] = page
    cases["course"].locator("#cxgPanel").wait_for(state="attached", timeout=5000)
    return cases


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--seconds", type=int, default=60)
    args = parser.parse_args()
    with contextlib.ExitStack() as stack:
        base = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="suite-bench-")))
        old, new = base / "old", base / "new"
        archive = subprocess.check_output(["git", "archive", "--format=zip", BASELINE], cwd=ROOT.parent)
        with ZipFile(io.BytesIO(archive)) as z:
            z.extractall(old)
        for name in release_files():
            dest = new / name
            dest.parent.mkdir(exist_ok=True, parents=True)
            dest.write_bytes((ROOT / name).read_bytes())
        pw = stack.enter_context(sync_playwright())
        runs = {p.name: test_context(pw, base, stack, p, p == old) for p in [old, new]}
        runs["new"]["course"].wait_for_timeout(1500)
        before = {name: sample(pages) for name, pages in runs.items()}
        runs["new"]["course"].wait_for_timeout(args.seconds * 1000)
        for name, pages in runs.items():
            after = sample(pages)
            print(name, {kind: [a - b for a, b in zip(count, before[name][kind])]
                         for kind, count in after.items()}, flush=True)


if __name__ == "__main__":
    main()
