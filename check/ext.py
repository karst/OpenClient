import json,time,urllib.request,subprocess,os,tarfile
v=json.load(urllib.request.urlopen('https://product-details.mozilla.org/1.0/firefox_versions.json'))['FIREFOX_ESR']; print('INFO',v)
urllib.request.urlretrieve(f'https://archive.mozilla.org/pub/firefox/releases/{v}/linux-x86_64/en-US/firefox-{v}.tar.xz','ff.tar.xz'); tarfile.open('ff.tar.xz').extractall('.',filter='tar')
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from evdev import UInput,ecodes as e,AbsInfo
IDS=["uBlock0@raymondhill.net","{446900e4-71c2-419f-a6a7-df9c091e268b}","sponsorBlocker@ajay.app","{762f9885-5a13-4abd-9c77-433dcd38b8fd}","NetflixPrime@Autoskip.io","{0d7cafdd-501c-49ca-8ebb-e3341caaa55e}","gdpr@cavi.au.dk","{9a3104a2-02c2-464c-b069-82344e5ed4ec}","deArrow@ajay.app"]
cmds=["refresh"]+[{"id":"extensions","item":i,"value":True} for i in IDS]
def mock(c): 
    r=subprocess.run(['node','check/mock.mjs','d',os.path.abspath('check/index.js'),json.dumps(c)],capture_output=True,text=True); 
    if r.returncode: print('ERR',r.stderr[-800:])
    return json.loads(r.stdout)
def tab(o): return [(x['title'],x['on'],x['subtitle'][:50]) for b in next(t for t in o['ui']['tabs'] if t['id']=='extensions')['blocks'] if b['type']=='list' for x in b['items']]
print('BEFORE',tab(mock(cmds)))
ab=lambda a,b:AbsInfo(0,a,b,0,0,0)
K=[e.BTN_A,e.BTN_B,e.BTN_X,e.BTN_Y,e.BTN_TL,e.BTN_TR,e.BTN_SELECT,e.BTN_START,e.BTN_MODE,e.BTN_THUMBL,e.BTN_THUMBR]
pad=UInput({e.EV_KEY:K,e.EV_ABS:[(e.ABS_X,ab(-32768,32767)),(e.ABS_Y,ab(-32768,32767)),(e.ABS_Z,ab(0,255)),(e.ABS_RX,ab(-32768,32767)),(e.ABS_RY,ab(-32768,32767)),(e.ABS_RZ,ab(0,255)),(e.ABS_HAT0X,ab(-1,1)),(e.ABS_HAT0Y,ab(-1,1))]},name='Microsoft X-Box 360 pad 0',vendor=0x28de,product=0x11ff,version=0x110)
time.sleep(1); subprocess.run('sudo chmod a+rw /dev/input/*',shell=True)
D=dict(up=(e.ABS_HAT0Y,-1),down=(e.ABS_HAT0Y,1),left=(e.ABS_HAT0X,-1),right=(e.ABS_HAT0X,1)); BT=dict(A=e.BTN_A,B=e.BTN_B,X=e.BTN_X,Y=e.BTN_Y,menu=e.BTN_START)
def press(*b,wait=.5):
    for x in b:
        t,c,o=(e.EV_ABS,*D[x]) if x in D else (e.EV_KEY,BT[x],1)
        pad.write(t,c,o);pad.syn();time.sleep(.08);pad.write(t,c,0);pad.syn();time.sleep(wait)
def start():
    o=Options();o.binary_location=os.path.abspath('firefox/firefox')
    for a in ('-profile',os.path.abspath('d/profile'),'--kiosk'): o.add_argument(a)
    d=webdriver.Firefox(options=o,service=Service(service_args=['--allow-system-access'])); return d
def ch(d,js,*a):
    with d.context('chrome'): return d.execute_script(js,*a)
shot=lambda n:subprocess.run(['import','-window','root',f'shots/{n}.png']); os.makedirs('shots',exist_ok=True)
d=start(); t0=time.time()
for i in range(60):
    time.sleep(2)
    n=ch(d,'return arguments[0].filter(i=>WebExtensionPolicy.getByID(i)?.active).length',IDS)
    if n==len(IDS): break
print('ADDED',n,'of',len(IDS),'in',round(time.time()-t0),'s, tabs',ch(d,'return gBrowser.tabs.map(t=>t.linkedBrowser.currentURI.spec)')); time.sleep(3); print('TABS',ch(d,'return gBrowser.tabs.map(t=>t.linkedBrowser.currentURI.spec)')); 0
# the store, with the normal button
d.get('https://addons.mozilla.org/en-US/firefox/addon/darkreader/'); time.sleep(6); 0
print('STORE pad there',d.execute_script('return [document.querySelector(".AMInstallButton-button")?.href, document.title, typeof navigator.mozAddonManager]'))
press('A',wait=1.5); 0
d.execute_script('document.querySelector(".AMInstallButton-button").focus()')
press('B',wait=2); d.get('https://addons.mozilla.org/en-US/firefox/addon/darkreader/'); time.sleep(5); press('A',wait=1)
for i in range(14 if False else 14):
    if d.execute_script('return document.activeElement?.classList.contains("AMInstallButton-button")'): break
    press('down',wait=.35)
print('STORE chosen',d.execute_script('return document.activeElement?.className')); press('A',wait=1.5); shot('4'); press('A',wait=12); shot('5')
print('STORE added',ch(d,'return !!WebExtensionPolicy.getByID("addon@darkreader.org")'),'tabs',ch(d,'return gBrowser.tabs.length'))
# Bitwarden's window
u=ch(d,'const p=WebExtensionPolicy.getByID("{446900e4-71c2-419f-a6a7-df9c091e268b}").extension; const u=p.manifest.browser_action?.default_popup??p.manifest.action?.default_popup; gBrowser.selectedTab=gBrowser.addTrustedTab(u); return u'); print('BIT',u); time.sleep(9); shot('6')
press('down',wait=.7); shot('7a'); press('down',wait=.7); shot('7b'); press('down',wait=.7); shot('7c'); press('down',wait=.7); shot('7d'); press('A',wait=5); shot('8a'); press('down','down',wait=.6); shot('8b'); press('A',wait=.8); press('A','right','A'); shot('8c')
print('BIT',ch(d,'return [gBrowser.selectedBrowser.contentTitle,gBrowser.selectedBrowser.currentURI.spec]')); press('B',wait=.6); press('B',wait=1.5); print('BIT closed',ch(d,'return gBrowser.selectedBrowser.currentURI.spec'))
print('LOG',ch(d,'return Services.console.getMessageArray().map(m=>m.message??String(m)).filter(x=>/0c1a5e0c/.test(x)&&!/Key event not/.test(x)).slice(-6).map(x=>x.slice(0,300))'))
d.quit(); time.sleep(3)
o=mock(["refresh"]); print('AFTER',tab(o))
o=mock(["refresh",{"id":"extensions","item":"gdpr@cavi.au.dk","value":False}]); print('OFF',[x for x in tab(o) if 'Consent' in x[0]])
d=start(); time.sleep(14); print('SECOND START',ch(d,'return [arguments[0].map(i=>!!WebExtensionPolicy.getByID(i)?.active).join(),!!WebExtensionPolicy.getByID("addon@darkreader.org")]',IDS)); d.quit(); time.sleep(2)
print('END',tab(mock(["refresh"])))
