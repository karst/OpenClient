import json,time,urllib.request,subprocess,os,glob,tarfile,base64
v=json.load(urllib.request.urlopen('https://product-details.mozilla.org/1.0/firefox_versions.json'))['FIREFOX_ESR']
urllib.request.urlretrieve(f'https://archive.mozilla.org/pub/firefox/releases/{v}/linux-x86_64/en-US/firefox-{v}.tar.xz','ff.tar.xz'); tarfile.open('ff.tar.xz').extractall('.',filter='tar')
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
B='{446900e4-71c2-419f-a6a7-df9c091e268b}'
r=subprocess.run(['node','check/mock.mjs','d',os.path.abspath('check/index.js'),json.dumps(['refresh',{"id":"extensions","item":B,"value":True}])],capture_output=True,text=True); print('MOCK',r.returncode)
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

OFF=False; d=start()
for i in range(40):
    time.sleep(2)
    if ch('return !!WebExtensionPolicy.getByID(arguments[0])?.active',B): break
time.sleep(8); ch(OPEN,B); time.sleep(6); print('LOOK first',json.dumps(inside(LOOK))[:500]); d.quit(); time.sleep(2)
MORE='const p=WebExtensionPolicy.getByID(arguments[0]),b=document.querySelector("browser[webextension-view-type=popup]");return {active:p.active,bg:p.extension.backgroundState,url:p.extension.manifest.browser_action?.default_popup,at:b?.currentURI?.spec,wgp:b?.browsingContext?.currentWindowGlobal?.documentURI?.spec,busy:b?.webProgress?.isLoadingDocument,pid:b?.browsingContext?.currentWindowGlobal?.osPid,views:[...p.extension.views].map(v=>[v.viewType,v.uri?.spec?.slice(-30),v.xulBrowser?.browsingContext?.currentWindowGlobal?.osPid]),err:Services.console.getMessageArray().map(m=>String(m.message??m)).filter(x=>/rror/.test(x)&&!/settings.services|Key event/.test(x)).slice(-12).map(x=>x.slice(0,280))}'
def round_(n,wait):
    global d
    d=start(); time.sleep(wait); d.get('https://example.com/'); time.sleep(3); ch(OPEN,B)
    for s in (3,10): time.sleep(s); print('LOOK',n,s,json.dumps(inside(LOOK))[:700]); print('RES',n,s,json.dumps(ch(MORE,B))[:1700])
    shot(n)
    ch('document.querySelector("browser[webextension-view-type=popup]").parentNode.parentNode.dispatchEvent(new MouseEvent("mousedown"))'); time.sleep(1)
round_('a_again',3); d.quit(); time.sleep(2)
round_('b_later',40)
ID='11111111-2222-4333-8444-555555555555'; b=lambda x:base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip('=')
jwt=b({"alg":"RS256","typ":"JWT"})+'.'+b({"exp":2100000000,"nbf":1700000000,"iat":1700000000,"sub":ID,"email":"test@example.com","name":"Test","email_verified":True,"premium":False,"sstamp":"x","amr":["Application"],"client_id":"browser","iss":"https://identity.bitwarden.com"})+'.c2ln'
S={'global_account_accounts':{ID:{"email":"test@example.com","name":"Test","emailVerified":True,"creationDate":"2024-01-01T00:00:00.000Z"}},'global_account_activeAccountId':ID,'global_account_activity':{ID:"2026-12-27T00:00:00.000Z"},f'user_{ID}_token_accessToken':jwt,f'user_{ID}_token_refreshToken':'fake',f'user_{ID}_kdfConfig_kdfConfig':{"kdfType":0,"iterations":600000},f'user_{ID}_userDecryptionOptions_decryptionOptions':{"hasMasterPassword":True}}

print('PUT',inside('return content.location.href') if 0 else '')
ch(OPEN,B); time.sleep(5); print('PUT',inside('await W.chrome.storage.local.set(Cu.cloneInto('+json.dumps(S)+',W));return 1')); d.quit(); time.sleep(2)
OFF=True; round_('c_locked',10); d.quit()
