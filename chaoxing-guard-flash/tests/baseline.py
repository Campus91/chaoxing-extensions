from playwright.sync_api import sync_playwright
from pathlib import Path
import json
from tempfile import TemporaryDirectory
from subprocess import check_output
from zipfile import ZipFile
from io import BytesIO

original = TemporaryDirectory(prefix='flash-baseline-')
root = Path(original.name)
archive = check_output(['git', 'archive', '--format=zip', '8a91e1f:chaoxing-guard-flash'], cwd=Path(__file__).resolve().parents[2])
with ZipFile(BytesIO(archive)) as package:
    package.extractall(root)

def source(p):
    return (root / p).read_text(encoding="utf-8")
def log(name,v):
    print(name, json.dumps(v,ensure_ascii=False))
with sync_playwright() as engine:
    browser=engine.chromium.launch(channel="msedge",headless=True,args=["--disable-background-networking","--disable-sync"])
    print('engine',browser.version)
    ctx=browser.new_context(offline=True)
    ctx.route("**/*", lambda route: route.abort())
    def fixture(html=""):
        page=ctx.new_page()
        page.set_content('<!DOCTYPE html><html><body>'+html+'</body></html>')
        page.evaluate("""() => {
          window.tasks=[]; window.stats=[]; window.originalAdd=EventTarget.prototype.addEventListener;
          window.setInterval=(f,ms)=>tasks.push({f,ms,repeat:true});
          window.setTimeout=(f,ms)=>tasks.push({f,ms,repeat:false});
          window.runTask=(ms)=>{let t=tasks.find(t=>t.ms===ms&&!t.ran);if(!t) throw Error("missing "+ms);t.ran=!t.repeat;t.f()};
          window.addEventListener('message',e=>{if(e.data?.type==='stats') stats.push(e.data)});
          window.chrome.storage={local:{get:(k,cb)=>cb({}),set:o=>{window.lastWrite=o}},onChanged:{addListener:f=>window.onStore=f}};
        }""")
        return page
    def run(p,n):
        p.add_script_tag(content=source(n))
    def flush(p):
        p.evaluate("""() => new Promise(resolve=>{const ch=new MessageChannel();ch.port1.onmessage=()=>{ch.port1.close();ch.port2.close();resolve(true)};ch.port2.postMessage('done')})""")
        p.wait_for_timeout(30)
    main='inject/patch-main.js'
    p=fixture('<input id="demo"><video></video>')
    run(p,main)
    p.evaluate("""() => {
        window.beforeCount=0;window.afterCount=0;
        document.querySelector('#demo').addEventListener('blur',()=>beforeCount++);
        window.postMessage({source:'cx-flash-settings',settings:{enabled:false}},'*')
    }""")
    flush(p)
    log("off-after-init",p.evaluate("""() => {
        const field=document.querySelector('#demo');
        field.addEventListener('blur',()=>afterCount++);field.dispatchEvent(new Event('blur'));
        runTask(3000);runTask(500);
        return {oldListener:beforeCount,newListener:afterCount,prototypeUnchanged:originalAdd===EventTarget.prototype.addEventListener,
          videoTouched:!!document.querySelector('video').__cxgTracked,intervals:tasks.filter(t=>t.repeat).map(t=>t.ms),
          mouseRescheduled:tasks.some(t=>t.ms>=2800&&t.ms<=5200&&!t.repeat&&t.ms!==4000)}
    }"""))
    p.close()
    p=fixture('<video></video>')
    run(p,main)
    p.evaluate("""() => {
       const video=document.querySelector('video');
       runTask(3000);window.calls=0;
       video.play=()=>{window.calls++;return Promise.reject(new Error('fixture rejected'))};
       video.dispatchEvent(new Event('playing'));video.dispatchEvent(new Event('pause'));
       runTask(3000);
    }""")
    flush(p)
    p.evaluate("() => {runTask(3000);runTask(4000)}")
    flush(p)
    log("failed-play",p.evaluate("() => ({calls,paused:document.querySelector('video').paused,reported:stats.at(-1)?.resumed})"))
    p.close()
    p=fixture('<main><h2>检测设备</h2><section><div><div><button id="ok">确定</button></div></div></section></main>')
    p.evaluate("() => {window.clicked=0;document.querySelector('#ok').addEventListener('click',()=>clicked++)}")
    run(p,main)
    p.evaluate("() => {runTask(2500);runTask(600);runTask(2500);runTask(600)}")
    log("unrelated-non-dialog",p.evaluate('() => ({clicks:clicked})'))
    p.close()
    p=fixture()
    run(p,'content.js')
    p.evaluate("""() => {
       for(const n of [10,3,11,4])window.postMessage({source:'cx-flash-relay',main:{source:'cx-flash-main',type:'stats',depth:1,mouseMoves:n,confirmed:0,resumed:0}},'*')
    }""")
    flush(p)
    log("two-siblings-expected-15",p.evaluate("() => document.getElementById('cxfStat').textContent"))
    p.close()
    p=fixture(source('popup.html').split('<body>')[1].split('<script')[0])
    run(p,'popup.js')
    log('popup-after-other-control-writes',p.evaluate("""() => {
       if(window.onStore)onStore({cx_flash_settings:{newValue:{autoConfirm:false}}},'local');
       document.querySelector('#mouseSim').click();
       return {subscribed:!!window.onStore,autoConfirmWritten:lastWrite.cx_flash_settings.autoConfirm}
    }"""))
    p.close()
    browser.close()
