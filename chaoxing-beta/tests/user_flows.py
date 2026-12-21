"""Functional checks shared by source and packaged builds, using only local fixtures."""
from playwright.sync_api import expect


def check_media(page, popup, course):
    page.bring_to_front()
    panel = page.locator("#cxgPanel")
    panel.locator('[data-field="nextDelay"]').select_option("1")
    expect(popup.locator("#nextDelay")).to_have_value("1")
    panel.locator('[data-field="autoNextMode"]').select_option("taskdone")
    expect(popup.locator("#autoNextMode")).to_have_value("taskdone")

    for cancel in (True, False):
        page.goto(course + "&next=1")
        expect(panel).to_be_visible()
        cards = page.frames[-1]
        assert "/knowledge/cards" in cards.url
        expect(panel.locator(".cxg-task")).to_contain_text("0 / 1")
        expect(panel.locator(".cxg-cancel")).not_to_be_visible()
        start = page.evaluate("performance.now()")
        task = cards.locator("#task")
        task.evaluate("""node => {
          node.setAttribute('data-task-status', 'completed');
          node.textContent = '学习通确认任务点已完成';
          node.setAttribute('title', '任务点已完成');
        }""")
        expect(panel.locator(".cxg-cancel")).to_be_visible()
        if cancel:
            panel.locator(".cxg-cancel").click()
            page.wait_for_timeout(1300)
            assert page.evaluate("fixture.clicks === 0")
        else:
            page.wait_for_function("fixture.clicks === 1", timeout=4000)
            assert page.evaluate("fixture.time") - start >= 950
            page.wait_for_timeout(1100)
            assert page.evaluate("fixture.clicks === 1")
    print("Two-way sync, nested frames, platform task evidence, countdown timing and cancellation OK", flush=True)


def check_space(page, worker, upgrade, courses, works):
    app = page.locator("#cxr-app")

    def tab(name):
        app.locator(f'[data-tab="{name}"]').first.click()

    def control(key):
        return app.locator(f'[data-focus="{key}"]')

    if upgrade:
        assert worker.evaluate("async()=>!(await chrome.storage.local.get('cxr.legacyOwner.v1'))['cxr.legacyOwner.v1']")
        control("settings-import").click()
        control("legacy-cancel").click()
        assert worker.evaluate("async()=>!(await chrome.storage.local.get('cxr.legacyOwner.v1'))['cxr.legacyOwner.v1']")
        control("settings-import").click()
        control("legacy-confirm").click()
        expect(app).to_contain_text("已隐藏 1 门课程")
        tab("chapter")
        expect(app).to_contain_text(courses[0])
        expect(app).to_contain_text(courses[1])
        tab("data")
        expect(app.locator(".cxr-course-title").first).to_have_text(courses[3])
        expect(control("course-105_20")).to_have_count(0)
        print("Opt-in migration of legacy ordering, hidden courses and chapters OK", flush=True)
    else:
        tab("data")
        expect(app.locator(".cxr-course")).to_have_count(6)
        control("data-manage").click()
        control("down-101_20").click()
        expect(app.locator(".cxr-course-title").first).to_have_text(courses[1])
        control("star-101_20").click()
        control("hide-105_20").click()
        control("data-manage").click()
        tab("chapter")
        expect(app).to_contain_text(courses[0])
        tab("data")
    expect(app.locator(".cxr-course")).to_have_count(5)
    control("course-101_20").click()
    expect(app).to_contain_text("课堂讲义")
    control("file-0").click()
    expect(app).to_contain_text("第七周课件")
    control("course-root").click()
    expect(app).to_contain_text("课堂讲义")
    control("course-back").click()
    expect(app.locator(".cxr-course")).to_have_count(5)
    tab("work")
    page.keyboard.press("/")
    search = control("work-search")
    expect(search).to_be_focused()
    search.fill(works[0])
    expect(app.locator(".cxr-row-title")).to_have_count(1)
    expect(search).to_be_focused()
    search.fill("")
    control("work-pending").check()
    expect(app.locator(".cxr-row-title")).to_have_count(4)
    control("work-pending").uncheck()
    expect(app.locator(".cxr-row-title")).to_have_count(6)
    print("Course ordering, chapter list, folders, keyboard, search and filters OK", flush=True)


def check_account_change(page, worker, space, courses, upgrade):
    app = page.locator("#cxr-app")
    origin = space.split("/base", 1)[0]
    if upgrade:
        assert worker.evaluate("async k=>(await chrome.storage.local.get(k))[k]", "cxr.legacyOwner.v1") == "i.chaoxing.com|101"
    page.goto(space + "?account=202")
    expect(app).to_contain_text("吴同学")
    app.locator('[data-tab="data"]').click()
    expect(app.locator(".cxr-course")).to_have_count(6)
    expect(app.locator(".cxr-course-title").first).to_have_text(courses[0])
    if upgrade:
        app.locator('[data-tab="settings"]').click()
        app.locator('[data-focus="settings-import"]').click()
        app.locator('[data-focus="legacy-confirm"]').click()
        expect(app).to_contain_text("旧版偏好已归入另一账号")
        assert worker.evaluate("async k=>!(await chrome.storage.local.get(k))[k]", "cxr.hiddenCourses.v1.i.chaoxing.com%7C202")
    page.goto(origin + "/base")
    expect(app).to_contain_text("陈同学")
    app.locator('[data-tab="data"]').click()
    expect(app.locator(".cxr-course")).to_have_count(5)
    print("Two accounts keep separate course preferences; legacy owner verified on upgrade", flush=True)
