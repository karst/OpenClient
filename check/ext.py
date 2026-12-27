import json,time,urllib.request,subprocess,os,tarfile
v=json.load(urllib.request.urlopen('https://product-details.mozilla.org/1.0/firefox_versions.json'))['FIREFOX_ESR']; print('INFO',v)
urllib.request.urlretrieve(f'https://archive.mozilla.org/pub/firefox/releases/{v}/linux-x86_64/en-US/firefox-{v}.tar.xz','ff.tar.xz'); tarfile.open('ff.tar.xz').extractall('.',filter='tar')
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from evdev import UInput,ecodes as e,AbsInfo
IDS=["uBlock0@raymondhill.net","{446900e4-71c2-419f-a6a7-df9c091e268b}"]
OLD=["x","sponsorBlocker@ajay.app","{762f9885-5a13-4abd-9c77-433dcd38b8fd}","NetflixPrime@Autoskip.io","{0d7cafdd-501c-49ca-8ebb-e3341caaa55e}","gdpr@cavi.au.dk","{9a3104a2-02c2-464c-b069-82344e5ed4ec}","deArrow@ajay.app"]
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

import http.server,threading
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(s): s.send_response(200);s.send_header('Content-Type','text/html');s.end_headers();s.wfile.write(b'<!doctype html><title>Sign in</title><body style="font:20px sans-serif;padding:80px"><h1>Sign in</h1><form><p><input id=u type=email name=email autocomplete=username placeholder=Email style="font-size:20px;width:300px"></p><p><input id=p type=password name=password autocomplete=current-password placeholder=Password style="font-size:20px;width:300px"></p><button>Sign in</button></form>')
    def log_message(s,*a):pass
threading.Thread(target=http.server.ThreadingHTTPServer(('',8099),H).serve_forever,daemon=True).start()
X=lambda *a:subprocess.run(['xdotool',*map(str,a)])
d=start()
for i in range(40):
    time.sleep(2)
    if ch(d,'return arguments[0].filter(i=>WebExtensionPolicy.getByID(i)?.active).length',IDS)==2: break
time.sleep(10); d.get('http://localhost:8099/'); time.sleep(4)
O=lambda:ch(d,'return [...document.querySelectorAll("browser[webextension-view-type=popup]")].map(b=>b.currentURI.spec)')
OPEN='const p=WebExtensionPolicy.getByID(arguments[0]).extension,m=p.manifest;openclientPad.open(p,(m.browser_action??m.action).default_popup)'
for r in range(3):
    X('mousemove',200,200); time.sleep(.2); X('mousemove',210,205,'click',1); time.sleep(2.5); shot(f'a{r}')
    print('MENU',r,d.execute_script('return [document.activeElement.id,[...document.querySelectorAll(":popover-open")].map(e=>e.localName+"#"+e.id+" "+Math.round(e.getBoundingClientRect().width)+"x"+Math.round(e.getBoundingClientRect().height))]'))
    X('mousemove',600,600,'click',1); time.sleep(.6)
X('mousemove',210,205,'click',1); time.sleep(1.5); X('type','--delay','60','me at home'); time.sleep(.6); press('down',wait=1); X('key','a'); press('up',wait=1); X('key','b'); press('down',wait=1); time.sleep(1)
try: print('ALERT',d.switch_to.alert.text)
except Exception as x: print('NO ALERT',type(x).__name__)
for n,i in (('ublock',IDS[0]),('bitwarden',IDS[1])):
    ch(d,OPEN,i); time.sleep(6); shot('b_'+n); print('OVER',n,O(),'tabs',ch(d,'return gBrowser.tabs.length')); press('B',wait=1.5); print('CLOSED',O())
print('LOG',ch(d,'return Services.console.getMessageArray().map(m=>m.message??String(m)).filter(x=>/0c1a5e0c|bitwarden|446900/i.test(x)&&!/Key event not/.test(x)).slice(-8).map(x=>x.slice(0,300))')); d.quit()
