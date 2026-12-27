import json,time,urllib.request,subprocess,os,glob,tarfile,base64
v=json.load(urllib.request.urlopen('https://product-details.mozilla.org/1.0/firefox_versions.json'))['FIREFOX_ESR']
urllib.request.urlretrieve(f'https://archive.mozilla.org/pub/firefox/releases/{v}/linux-x86_64/en-US/firefox-{v}.tar.xz','ff.tar.xz'); tarfile.open('ff.tar.xz').extractall('.',filter='tar')
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
B='{446900e4-71c2-419f-a6a7-df9c091e268b}'
U='uBlock0@raymondhill.net'
def mod(f,c): r=subprocess.run(['node','check/mock.mjs','d',os.path.abspath('check/'+f),json.dumps(c)],capture_output=True,text=True); print('MOCK',f,r.returncode,r.stderr[-300:])
def start():
    o=Options(); o.binary_location=os.path.abspath('firefox/firefox')
    for a in('-profile',os.path.abspath('d/profile'),'--kiosk'): o.add_argument(a)
    if OFF: o.set_preference('network.dns.localDomains','api.bitwarden.com,identity.bitwarden.com,vault.bitwarden.com,notifications.bitwarden.com,events.bitwarden.com,push.bitwarden.com')
    d=webdriver.Firefox(options=o,service=Service(service_args=['--allow-system-access'])); d.set_script_timeout(25); return d
def ch(js,*a):
    with d.context('chrome'): return d.execute_script(js,*a)
def ach(js,*a):
    with d.context('chrome'): return d.execute_async_script(js,*a)
OPEN='const p=WebExtensionPolicy.getByID(arguments[0]).extension,m=p.manifest;openclientPad.open(p,(m.browser_action??m.action).default_popup)'
def inside(code):
    return ach('const cb=arguments[arguments.length-1],b=document.querySelector("browser[webextension-view-type=popup]")??gBrowser.selectedBrowser,mm=b.messageManager;mm.addMessageListener("dbg",function f(m){mm.removeMessageListener("dbg",f);cb(m.data)});mm.loadFrameScript("data:,"+encodeURIComponent(arguments[0]),false)','(async()=>{const W=content.wrappedJSObject;'+code+'})().then(x=>sendAsyncMessage("dbg",x),e=>sendAsyncMessage("dbg","ERR "+e))')
LOOK='return {url:content.location.href,cls:content.document.documentElement.className,html:content.document.body?.innerHTML.length,text:content.document.body?.innerText?.slice(0,160),log:[...Cc["@mozilla.org/consoleAPI-storage;1"].getService(Ci.nsIConsoleAPIStorage).getEvents()].filter(e=>/error|warn/.test(e.level)).slice(-6).map(e=>[...e.arguments].map(a=>{try{return String(a?.stack??a?.message??a).slice(0,260)}catch{return "?"}}).join(" ")),err:Services.console.getMessageArray().map(m=>String(m.message)).filter(x=>/rror/.test(x)).slice(-4).map(x=>x.slice(0,300))}'
os.makedirs('shots',exist_ok=True); shot=lambda n:subprocess.run(['import','-window','root',f'shots/{n}.png'])

OFF=False
def state(n):
    ch(OPEN,B); time.sleep(7); x=inside(LOOK); shot(n)
    print('LOOK',n,x['url'][-45:],repr(x['text'][:60]),ch('return arguments[0].map(i=>{const e=WebExtensionPolicy.getByID(i)?.extension;return e&&[e.backgroundState,e.uuid]})',[B,U]))
    try: print('RES',n,'kept:',inside('return W.wrappedJSObject?1:1'),ach('const cb=arguments[arguments.length-1];(async()=>{const e=WebExtensionPolicy.getByID(arguments[0]).extension;const v=[...e.views].find(v=>v.viewType==="background");return v?.uri?.spec?.slice(-40)??"no background page"})().then(cb,x=>cb("ERR "+x))',B))
    except Exception as x: print('RES',n,x)
    print('KEYS',n,inside('return await new Promise((ok,no)=>{const s=content.document.createElement("a");const r=W.eval?W.eval("(async()=>{const k=await browser.storage.local.get(null);await browser.storage.local.set({oc_test:(k.oc_test??0)+1});return JSON.stringify([Object.keys(k).length,k.oc_test??0])})()"):null;if(!r)return ok("no eval");r.then(ok,no)})'))
    ch('document.querySelector("browser[webextension-view-type=popup]").parentNode.parentNode.dispatchEvent(new MouseEvent("mousedown"))'); time.sleep(1)
def go(n,first=False):
    global d
    d=start(); time.sleep(4)
    if first:
        for i in range(40):
            time.sleep(2)
            if ch('return arguments[0].every(i=>WebExtensionPolicy.getByID(i)?.active)',[B,U]): break
        time.sleep(8)
    d.get('https://example.com/'); time.sleep(3); state(n); d.quit(); time.sleep(2)
E=[{"id":"extensions","item":x,"value":True} for x in (B,U)]
mod('old.js',['refresh']+E); go('1_old_first',True); go('2_old_again')
mod('new.js',['refresh']); go('3_new'); go('4_new_again'); mod('new.js',['refresh',{"id":"ideas","item":"netflix"}]); go('5_after_change')
print('RES prefs',[l[:400] for l in open('d/profile/prefs.js') if 'webextensions.uuids' in l], 'user.js' , 'uuids' in open('d/profile/user.js').read())
import shutil; shutil.rmtree('d'); mod('new.js',['refresh']+E); go('6_fresh',True); go('7_fresh_again')
