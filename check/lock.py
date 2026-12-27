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
ID='11111111-2222-4333-8444-555555555555'; b=lambda x:base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip('=')
jwt=b({"alg":"RS256","typ":"JWT"})+'.'+b({"exp":2100000000,"nbf":1700000000,"iat":1700000000,"sub":ID,"email":"test@example.com","name":"Test","email_verified":True,"premium":False,"sstamp":"x","amr":["Application"],"client_id":"browser","iss":"https://identity.bitwarden.com"})+'.c2ln'
S={'global_account_accounts':{ID:{"email":"test@example.com","name":"Test","emailVerified":True,"creationDate":"2024-01-01T00:00:00.000Z"}},'global_account_activeAccountId':ID,'global_account_activity':{ID:"2026-12-27T00:00:00.000Z"},f'user_{ID}_token_accessToken':jwt,f'user_{ID}_token_refreshToken':'fake',f'user_{ID}_kdfConfig_kdfConfig':{"kdfType":0,"iterations":600000},f'user_{ID}_userDecryptionOptions_decryptionOptions':{"hasMasterPassword":True},f'user_{ID}_masterPassword_masterKeyHash':'x','oc_test':1}
# straight in the storage of the extension, from Firefox itself
DB='const cb=arguments[arguments.length-1],A=[...arguments];(async()=>{const e=WebExtensionPolicy.getByID(A[0]).extension,{ExtensionStorageIDB:I}=ChromeUtils.importESModule("resource://gre/modules/ExtensionStorageIDB.sys.mjs");const p=I.getStoragePrincipal(e);const db=await I.open(p,e.hasPermission("unlimitedStorage"));%s})().then(cb,x=>cb("ERR "+x))'
def look(n):
    r=ach(DB%'const a=await db.get(null);return [Object.keys(a).length,a.oc_test??null,Object.keys(a).filter(k=>/account_accounts|token_|applicationId/.test(k)),a.global_applicationId_appId??null]',B); ch(OPEN,B); time.sleep(8); x=inside(LOOK); shot(n); print('LOOK',n,r,x['url'][-30:] if isinstance(x,dict) else x,repr(x['text'][:110]) if isinstance(x,dict) else '')
    ch('document.querySelector("browser[webextension-view-type=popup]")?.parentNode.parentNode.dispatchEvent(new MouseEvent("mousedown"))'); time.sleep(1)
def go(n,first=False,put=False,hard=False):
    global d
    d=start(); time.sleep(5)
    if first:
        for i in range(40):
            time.sleep(2)
            if ch('return !!WebExtensionPolicy.getByID(arguments[0])?.active',B): break
        time.sleep(10)
    d.get('https://example.com/'); time.sleep(3)
    if put: print('PUT',ach(DB%'await db.set(A[1]);return 1',B,S))
    else: look(n)
    if hard:
        time.sleep(3)
        try: ch('Services.startup.quit(Ci.nsIAppStartup.eForceQuit)')
        except Exception: pass
        time.sleep(5)
    try: d.quit()
    except Exception: pass
    time.sleep(2)
mod('new.js',['refresh',{"id":"extensions","item":B,"value":True}]); go('1_first',True); OFF=True; go('put',put=True)
go('2_again'); go('3_closed_like_we_do',hard=True); go('4_again'); mod('new.js',['refresh',{"id":"ideas","item":"netflix"}]); go('5_after_a_module_change'); go('6_again')
