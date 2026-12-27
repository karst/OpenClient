import json,time,urllib.request,subprocess,os,tarfile
v=json.load(urllib.request.urlopen('https://product-details.mozilla.org/1.0/firefox_versions.json'))['FIREFOX_ESR']; print('INFO',v)
urllib.request.urlretrieve(f'https://archive.mozilla.org/pub/firefox/releases/{v}/linux-x86_64/en-US/firefox-{v}.tar.xz','ff.tar.xz'); tarfile.open('ff.tar.xz').extractall('.',filter='tar')
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
IDS=["sponsorBlocker@ajay.app","{762f9885-5a13-4abd-9c77-433dcd38b8fd}","addon@darkreader.org","{446900e4-71c2-419f-a6a7-df9c091e268b}"]
cmds=["refresh"]+[{"id":"extensions","item":i,"value":True} for i in IDS]
def mock(c,D='d'): 
    r=subprocess.run(['node','check/mock.mjs',D,os.path.abspath('check/index.js'),json.dumps(c)],capture_output=True,text=True); 
    if r.returncode: print('ERR',r.stderr[-800:])
    return json.loads(r.stdout)
def tab(o): return [(x['title'],x['on'],x['subtitle'][:50]) for b in next(t for t in o['ui']['tabs'] if t['id']=='extensions')['blocks'] if b['type']=='list' for x in b['items']]

import glob,shutil
def start(D):
    o=Options();o.binary_location=os.path.abspath('firefox/firefox')
    for a in ('-profile',os.path.abspath(D+'/profile'),'--kiosk'): o.add_argument(a)
    d=webdriver.Firefox(options=o,service=Service(service_args=['--allow-system-access'])); d.set_script_timeout(30); return d
def ach(d,js,*a):
    with d.context('chrome'): return d.execute_async_script('const cb=arguments[arguments.length-1],A=[...arguments];(async()=>{const {extensionStorageSync:X}=ChromeUtils.importESModule("resource://gre/modules/ExtensionStorageSync.sys.mjs"),E=(i)=>WebExtensionPolicy.getByID(i).extension,{PlacesUtils:P}=ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");'+js+'})().then(cb,e=>cb("ERR "+e))',*a)
def ch(d,js,*a):
    with d.context('chrome'): return d.execute_script(js,*a)
def files(a,b):
    os.makedirs(b+'/OpenClient/shared',exist_ok=True)
    for f in ('websites.json','extensions.json'):
        if os.path.exists(f'{a}/OpenClient/{f}'): shutil.copy(f'{a}/OpenClient/{f}',f'{b}/OpenClient/')
    for f in glob.glob(a+'/OpenClient/shared/*.json'): shutil.copy(f,b+'/OpenClient/shared/')
def wait(d):
    for i in range(40):
        time.sleep(2)
        if ach(d,'return A[0].every(i=>WebExtensionPolicy.getByID(i)?.active)',IDS): return i*2
G='const o={};for(const i of A[0])o[i]=await X.get(E(i),null);return o'
mock(cmds,'pc'); d=start('pc'); 0;print('PC added',wait(d)); time.sleep(35)
g=ach(d,G,IDS); print('PC KEYS',{k:sorted(v)[:12] if isinstance(v,dict) else v for k,v in g.items()} if isinstance(g,dict) else g)
print('SET',ach(d,'await X.set(E("sponsorBlocker@ajay.app"),{minDuration:7});await X.set(E("addon@darkreader.org"),{enabled:false});await P.bookmarks.insert({parentGuid:P.bookmarks.unfiledGuid,url:"https://one.example/",title:"One"});return 1')); time.sleep(14); d.quit(); time.sleep(2)
t=open(glob.glob('pc/OpenClient/shared/*.json')[0]).read(); print('FILE',len(t),'bitwarden' if '446900' in t else 'no bitwarden',[k for k in json.loads(t)['items']][:12])
files('pc','deck'); o=mock(['refresh'],'deck'); print('DECK list',[x for x in tab(o) if x[1]]); d=start('deck'); print('DECK added',wait(d)); time.sleep(40)
g=ach(d,G,IDS); print('DECK',g['sponsorBlocker@ajay.app'].get('minDuration'),g['addon@darkreader.org'].get('enabled'),ach(d,'const o=[];await P.bookmarks.fetch({url:"https://one.example/"},b=>o.push(b.title));return o'))
print('LOG',ch(d,'return Services.console.getMessageArray().map(m=>m.message??String(m)).filter(x=>/OpenClient|0c1a5e0c/.test(x)&&!/Key event not/.test(x)).slice(-5).map(x=>x.slice(0,300))')); d.quit()
