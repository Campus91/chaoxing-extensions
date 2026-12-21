"""Run Suite against synthetic pages in a disposable, offline browser profile."""
import argparse
import contextlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HOST = "https://mooc1.chaoxing.com"
COURSE = HOST + "/mycourse/studentstudy?courseId=101&chapterId=51"
PLAYER = HOST + "/ananas/modules/video/index.html"
SPACE = "https://i.chaoxing.com/base"
BASELINE = "e1d1cbc:chaoxing-suite"
DUMMY = "OFFLINE_TEST_PLACEHOLDER"
HEAD = """<!doctype html><meta charset="utf-8"><title>离线原页</title>
<script>
window.fixture = {early: Object.hasOwn(document, 'hidden'), blurs: 0, moves: 0, clicks: 0, exposed: false}
window.addEventListener('blur', () => fixture.blurs++);
document.addEventListener('mousemove', e => { if (!e.isTrusted) fixture.moves++; });
window.addEventListener('message', e => {
  if (JSON.stringify(e.data)?.includes('OFFLINE_TEST_PLACEHOLDER')) fixture.exposed = true;
});
</script><style>body {font:16px system-ui; margin:20px; background:#f6f7fb}video {width:100%;height:175px}</style>"""
COURSE_HTML = HEAD + """
<h2>数据结构 · 第一章</h2><p>1.1 线性表的定义</p>
<iframe style="width:58vw; height:310px; border:0" src="/ananas/modules/video/index.html"></iframe>
<br><button id="nextBtn" onclick="fixture.clicks++">下一节</button>"""
PLAYER_HTML = HEAD + """<video muted controls playsinline></video>
<main><h2>检测设备</h2><section><div><div><button id="ordinary" onclick="fixture.clicks++">确定</button></div></div></section></main>
<script>
const canvas = document.createElement('canvas');
const pen = canvas.getContext('2d');
setInterval(() => { pen.fillStyle = '#242b44'; pen.fillRect(0,0,300,150); }, 100);
const media = document.querySelector('video');
media.srcObject = canvas.captureStream(10);
</script>"""
SPACE_HTML = HEAD + """<input type="hidden" id="uid" value="101"><p class="user-name">陈同学</p><img class="head-img"
src="https://photo.chaoxing.com/p/101_80"><a id="original" href="/message/list">消息</a><script>document.getElementById("original").focus()</script>"""
OTHER = HEAD + """<h1>独立页面</h1><div class="TiMu">示例题</div>
<button onclick="fixture.clicks++">提交</button>"""
QUIZ_HTML = HEAD + """<form id="work">
<div class="TiMu"><div class="Zy_TItle">[单选题] 示例问题</div>
<label><input type="radio" name="choice" value="A">A. 第一项</label>
<label><input type="radio" name="choice" value="B">B. 第二项</label></div>
<button type="button" id="send">提交</button><div class="quiz-result" role="status"></div></form>
<script>
document.querySelector("#send").onclick = () => {
  fixture.clicks++;
  document.querySelector('[role="status"]').textContent = '提交成功'
};
</script>"""
COURSES = ["数据结构与算法", "高等数学（下）", "大学英语 · 阅读与写作", "计算机网络", "设计史", "概率论与数理统计"]
WORKS = ["第二章练习 · 栈与队列", "定积分及其应用", "阅读报告与提纲", "网络分层与协议", "现代设计思潮", "条件概率"]
MESSAGES = ["课程资料有更新，请查收", "周三实验室开放时间调整", "第六周教学安排"]
SEED = {"enabled": False, "mig052": True, "aiApiKey": DUMMY, "aiEnabled": False,
        "modSpace": True, "modGuard": True, "modPanel": True, "modQuiz": False, "modBasic": True,
        "nextDelay": 2.5, "autoPlay": False, "speed": 1.5, "mouseInterval": 2, "muted": False,
        "quizFill": False, "autoQuizSubmit": True, "aiProvider": "zhipu", "aiWebDoubao": False}


def setup_routes(context, worker, *, static_video=False):
    def serve(route):
        url = route.request.url
        if url.startswith(COURSE + "&quiz="):
            scenario = url.rsplit("=", 1)[-1]
            content = HEAD + f'<iframe width="840" height="400" src="/mooc-ans/work/doHomeWorkNew?workId=42&amp;case={scenario}"></iframe>'
        elif url == COURSE + "&next=1":
            content = HEAD + """
            <div class="chapter-tabs"><button>视频</button></div>
            <iframe src="/knowledge/cards?chapter=51" style="height:410px; width:800px"></iframe>
            <button id="nextBtn" onclick="fixture.clicks++;fixture.time=performance.now()">下一节</button>"""
        elif url.startswith(HOST + "/knowledge/cards"):
            content = HEAD + '<p data-task-status="pending" id="task">离线任务点</p>'
        elif url.startswith(PLAYER):
            content = PLAYER_HTML
            if static_video:
                content = content.replace("setInterval(() =>", "requestAnimationFrame(() =>")
        elif url.startswith(HOST + "/mycourse/studentstudy"):
            content = COURSE_HTML
        elif url.startswith(SPACE):
            content = SPACE_HTML
            if url.endswith("account=202"):
                content = content.replace("101", "202").replace("陈同学", "吴同学")
        elif url.startswith(HOST + '/mooc-ans/work/doHomeWorkNew'):
            content = QUIZ_HTML
            if url.endswith('case=selected'):
                content = content.replace('name="choice" value="B"', 'name="choice" value="B" checked')
            elif url.endswith('case=blocked'):
                content += '<div role="alertdialog">请检查当前操作 <button onclick="fixture.clicks++">确定</button></div>'
            elif url.endswith('case=unknown'):
                content = content.replace("textContent = '提交成功'", "textContent = '暂时无法确定结果'")
        elif url.startswith(HOST):
            content = OTHER
        else:
            return route.abort()
        route.fulfill(status=200, content_type="text/html", body=content)

    context.route(re.compile(r"^https?://"), serve)
    courses = "".join(f'<div class="course"><input class="courseId" value="{i}">'
                      f'<input class="clazzId" value="20"><input class="cpi" value="30">'
                      f'<div class="course-name">{name}</div></div>' for i, name in enumerate(COURSES, 101))
    works = "".join(f'<li data="{HOST}/work/task?taskrefId={i}&courseId={i}&clazzId=20">'
                    f'<p>{task}</p><span>《{course}》</span><span class="fr">剩余{hours}小时24分钟</span>'
                    f'<span class="status">{status}</span></li>'
                    for i, (course, task, hours, status) in enumerate(zip(COURSES, WORKS,
                        [5, 49, 98, 131, 240, 330], ["未交", "未交", "未交", "未交", "已完成", "已完成"]), 101))
    msgs = "".join(f'<li><a href="/message/detail?id={i}">{name}</a> 2026-11-2{i}</li>'
                   for i, name in enumerate(MESSAGES))
    worker.evaluate("""fixtures => {
      self.qaRequests = [];
      self.fetch = async (url, init = {}) => {
        const target = new URL(url);
        self.qaRequests.push(target.hostname + target.pathname);
        const key = Object.keys(fixtures).find(key => target.pathname.endsWith(key));
        if (!key) throw Error("No local fixture for this endpoint");
        const data = key === '/stu-datalist' && target.searchParams.has('dataId') ? fixtures.child : fixtures[key];
        const response = new Response(data, {status: 200, headers: {'Content-Type': 'text/html'}});
        Object.defineProperty(response, 'url', {value: target.href});
        return response;
      };
    }""", {"courselistdata": courses, "/work/stu-work": works, "/message/list": msgs,
           "/stucoursemiddle": '<a data-url="/mooc2-ans/coursedata/stu-datalist?courseid=101">资料</a>',
           "/stu-datalist": """<input id="courseid" value="101"><input id="classId" value="20">
            <ul class="dataBody_td"><li onclick="toOpen('notes','afolder','7','','','','','','20','ok')">
            <dl><dt>课堂讲义</dt></dl></li></ul>""",
           "child": """<ul class="dataBody_td" type="tch-courseware"><li>
            <dl><dt>第七周课件</dt></dl></li></ul>""",
           "/base/tNotice": msgs, "/base/tMsg": msgs, "/work/task": "<div>测试详情</div>"})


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
    def is_suite(worker):
        return worker.url.startswith("chrome-extension://") and worker.url.endswith("/background.js") and (
            not worker_id or worker.url == f"chrome-extension://{worker_id}/background.js"
        )
    worker = next((worker for worker in context.service_workers if is_suite(worker)), None)
    if worker is None:
        worker = context.wait_for_event("serviceworker", predicate=is_suite, timeout=7500)
    context.set_default_timeout(5000)
    return context, page, worker


def popup_for(context, worker):
    popup = context.new_page()
    popup.set_viewport_size({"width": 425, "height": 680})
    popup.goto(worker.url.rsplit("/", 1)[0] + "/popup.html")
    popup.wait_for_timeout(200)
    return popup


def write_old_profile(pw, profile, unpacked):
    archive = subprocess.check_output(["git", "archive", "--format=zip", BASELINE], cwd=ROOT.parent)
    with ZipFile(io.BytesIO(archive)) as old:
        old.extractall(unpacked)
    with contextlib.ExitStack() as stack:
        context, page, worker = launch(pw, profile, "msedge", unpacked, stack)
        setup_routes(context, worker)
        worker.evaluate("async conf => chrome.storage.local.set(conf)", {
            "cx_suite_settings": SEED,
            "cxr.courseOrder.v1": ["104_20", "101_20"],
            "cxr.hiddenCourses.v1": ["105_20"],
            "cxr.chapterCourses.v1": ["101_20", "102_20"],
        })
        page.goto(COURSE)
        page.wait_for_timeout(400)
        assert page.evaluate("fixture.early && fixture.exposed")
        popup = popup_for(context, worker)
        popup.locator("#nextDelay").select_option("5")
        popup.wait_for_timeout(300)
        assert worker.evaluate("async()=> (await chrome.storage.local.get('cx_suite_settings')).cx_suite_settings.nextDelay") == 2.5
        popup.locator("#speed").select_option("2")
        page.reload()
        page.wait_for_timeout(400)
        assert worker.evaluate("async()=> (await chrome.storage.local.get('cx_suite_settings')).cx_suite_settings.speed") == 1
        worker.evaluate("async settings=>chrome.storage.local.set({cx_suite_settings:settings})", SEED)
        print("1.1.0 baseline verified, synthetic profile ready", flush=True)


def wait_clean(page):
    page.wait_for_timeout(250)
    for frame in page.frames:
        assert frame.evaluate("""() => {
            const before = fixture.blurs;
            window.dispatchEvent(new Event('blur'));
            return fixture.blurs === before + 1 && !fixture.early && !fixture.exposed &&
                   !Object.hasOwn(document,'hidden') && !document.querySelector('#cxgPanel,#cxr-app');
        }"""), frame.url


def run(context, page, worker, output, upgrade):
    print(context.new_cdp_session(page).send("Browser.getVersion")["product"], flush=True)
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    context.on("page", lambda tab: tab.on("pageerror", lambda err: errors.append(str(err))))
    setup_routes(context, worker)

    def shot(tab, name, selector=None):
        if output:
            output.mkdir(exist_ok=True, parents=True)
            target = tab.locator(selector) if selector else tab
            target.screenshot(path=output / (name + ".png"), animations="disabled")

    def state():
        return worker.evaluate("""async () => {
          const conf = (await chrome.storage.local.get('cx_suite_settings')).cx_suite_settings;
          return [conf?.enabled, conf?.speed, conf?.nextDelay, conf?.quizMode, !!conf?.aiApiKey];
        }""")

    if not upgrade:
        # Settings are written via the same trusted UI used in an ordinary installation.
        first = popup_for(context, worker)
        first.locator("#enabled").uncheck()
        first.wait_for_timeout(200)
        first.close()
    page.goto(COURSE)
    wait_clean(page)
    popup = popup_for(context, worker)
    expect(popup.locator("#enabled")).not_to_be_checked()
    if upgrade:
        assert state()[1:3] == [1.5, 2.5], state()
        assert not state()[-1], "legacy plaintext field was not removed"
        assert worker.evaluate("""async expected => {
          const info = (await chrome.storage.local.get('cx_suite_private_v1')).cx_suite_private_v1;
          return info?.keys?.zhipu === expected && !info?.keys?.deepseek;
        }""", DUMMY), "key migration failed"
    print("Configuration and disabled startup OK", flush=True)

    popup.locator("#enabled").check()
    expect(page.locator("#cxgPanel")).to_be_visible()
    popup.locator("#modBasic").uncheck()
    popup.locator("#modGuard").uncheck()
    page.wait_for_timeout(300)
    for frame in page.frames:
        assert frame.evaluate("!Object.hasOwn(document,'hidden') && !fixture.exposed")
    popup.locator("#modGuard").check()
    popup.locator("#modBasic").check()
    popup.locator("#secBasic").evaluate("el => el.open = true")
    popup.locator("#nextDelay").select_option("5")
    popup.wait_for_timeout(300)
    assert state()[2] == 5, state()
    popup.locator("#speed").select_option("2")
    popup.wait_for_timeout(200)
    page.reload()
    expect(page.locator("#cxgPanel")).to_be_visible()
    assert state()[1:3] == [2, 5], state()
    for frame in page.frames:
        assert frame.evaluate("!fixture.exposed")
    popup.locator("#secBasic").evaluate("el => el.open = false")
    popup.evaluate("window.scrollTo(0,0)")
    shot(popup, "popup")
    shot(page, "panel", "#cxgPanel")
    for _ in range(3):
        popup.locator("#modPanel").uncheck()
        expect(page.locator("#cxgPanel")).to_have_count(0)
        popup.locator("#modPanel").check()
        expect(page.locator("#cxgPanel")).to_have_count(1)
    page.wait_for_timeout(2800)
    for frame in page.frames:
        assert frame.evaluate("fixture.clicks === 0 && !fixture.exposed")
    from user_flows import check_account_change, check_media, check_space
    check_media(page, popup, COURSE)
    print("Delay, speed, module toggles, passive buttons and routing OK", flush=True)
    popup.locator("#modQuiz").check()
    popup.locator("#secQuiz").evaluate("el => el.open = true")
    mode = popup.locator("#quizMode")
    expect(mode).to_have_value("cautious")
    popup.locator("#quizFill").check()
    popup.locator("#autoNextMode").evaluate("el => el.closest('details').open = true")
    popup.locator("#autoNextMode").select_option("off")
    popup.wait_for_timeout(250)
    page.bring_to_front()
    page.goto(COURSE + "&quiz=1")
    quiz = page.frames[-1]
    page.wait_for_timeout(2600)
    assert quiz.evaluate("fixture.clicks === 0 && !document.querySelector('input:checked')")
    warning = popup.locator("#directConfirmDialog")
    mode.select_option("direct")
    expect(warning).to_be_visible()
    shot(popup, "warning")
    popup.locator("#cancelDirect").click()
    expect(mode).to_have_value("cautious")
    assert state()[3] != "direct"
    mode.select_option("direct")
    popup.locator("#confirmDirect").click()
    expect(mode).to_have_value("direct")
    popup.wait_for_timeout(240)
    assert state()[3] == "direct"
    page.bring_to_front()
    page.goto(COURSE + "&quiz=1")
    quiz = page.frames[-1]
    quiz.wait_for_function("fixture.clicks === 1", timeout=11000)
    page.wait_for_timeout(2000)
    assert quiz.evaluate("fixture.clicks === 1 && !!document.querySelector('input:checked')")
    expect(page.locator('.cxg-status')).to_contain_text('测验提交已确认')
    expect(page.locator('.cxg-alert')).to_be_visible()
    shot(page, 'panel-direct', '#cxgPanel')
    for scenario, status in [('selected', '已选答案'), ('blocked', '手动'), ('unknown', '提交结果未确认')]:
        page.goto(COURSE + "&quiz=" + scenario)
        expect(page.locator(".cxg-status")).to_contain_text(status, timeout=15000)
        frame = page.frames[-1]
        assert frame.evaluate("fixture.clicks") == int(scenario == "unknown")
        if scenario == 'selected':
            assert frame.evaluate("document.querySelector('input:checked').value") == 'B'
    # Under direct mode all excluded routes must still stay inert.
    for path in ["/exam/sample", "/work/doHomeWorkNew", "/passport/login"]:
        page.goto(HOST + path)
        wait_clean(page)
        assert page.evaluate("fixture.clicks === 0")
    popup.locator("#switchToCautious").click()
    expect(mode).to_have_value("cautious")
    print("Quiz intensity, cancellation, confirmed choice, one submission and exit OK", flush=True)
    print("Exam, standalone homework and login excluded", flush=True)

    page.goto(SPACE)
    expect(page.locator("#cxr-app")).to_be_visible()
    for tab in ["work", "data", "chapter", "msg", "settings"]:
        page.locator(f'#cxr-app [data-tab="{tab}"]').first.click()
        page.wait_for_timeout(320)
        if tab in ("work", "data", "msg"):
            sample = {"work": WORKS[0], "data": COURSES[0], "msg": MESSAGES[0]}[tab]
            expect(page.locator("#cxr-app")).to_contain_text(sample)
        shot(page, "space-" + tab)
    check_space(page, worker, upgrade, COURSES, WORKS)
    check_account_change(page, worker, SPACE, COURSES, upgrade)
    page.set_viewport_size({"width": 420, "height": 740})
    page.emulate_media(color_scheme="dark")
    page.locator('#cxr-app [data-tab="work"]').first.click()
    page.wait_for_timeout(300)
    shot(page, "space-dark-compact")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 2")
    popup.locator("#modSpace").uncheck()
    expect(page.locator("#cxr-app")).to_have_count(0)
    expect(page).to_have_title("离线原页")
    assert page.evaluate("getComputedStyle(document.body).display !== 'none'")
    expect(page.locator('#original')).to_be_focused()
    popup.locator("#modSpace").check()
    page.goto(SPACE + "?cxrevamp=off")
    page.wait_for_timeout(300)
    expect(page.locator("#cxr-app")).to_have_count(0)
    print("Five space views, narrow dark layout, original-page restore OK", flush=True)
    assert not errors, errors


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--channel", choices=["msedge", "chrome"], default="msedge")
    parser.add_argument("--zip", type=Path)
    parser.add_argument("--upgrade", action="store_true")
    parser.add_argument("--screens", type=Path)
    args = parser.parse_args()
    if args.upgrade and args.channel != "msedge":
        parser.error("The in-place upgrade case uses Edge.")
    with contextlib.ExitStack() as stack:
        base = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="suite-review-")))
        unpacked = base / "extension"
        profile = base / "profile"
        pw = stack.enter_context(sync_playwright())
        if args.upgrade:
            write_old_profile(pw, profile, unpacked)
        if args.zip:
            with ZipFile(args.zip) as candidate:
                candidate.extractall(unpacked)
        elif args.upgrade:
            from package import release_files
            for name in release_files():
                target = unpacked / name
                target.parent.mkdir(exist_ok=True, parents=True)
                target.write_bytes((ROOT / name).read_bytes())
        else:
            unpacked = ROOT
        context, page, worker = launch(pw, profile, args.channel, unpacked, stack)
        if args.upgrade:
            # The documented unpacked in-place upgrade requires a reload in the extension manager.
            # Using the same API in the disposable profile invalidates the persistent SW script cache.
            with context.expect_event("serviceworker", predicate=lambda new: new.url == worker.url,
                                      timeout=15000) as reloaded:
                worker.evaluate("() => { setTimeout(() => chrome.runtime.reload(), 100); }")
            worker = reloaded.value
        expected_version = json.loads((unpacked / "manifest.json").read_text(encoding="utf-8"))["version"]
        assert worker.evaluate("chrome.runtime.getManifest().version") == expected_version
        run(context, page, worker, args.screens, args.upgrade)


if __name__ == "__main__":
    main()
