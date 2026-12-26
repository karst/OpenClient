import sys,os,json,time,subprocess,glob,threading,urllib.parse as U
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
W=sys.platform=='win32'; here=os.path.dirname(os.path.abspath(__file__)); cur=os.path.join(os.environ['OPENCLIENT_TEST_TO'],'current'); data=os.path.abspath('data'); sys.stdout.reconfigure(encoding='utf-8')
R=[]
def ck(n,c,x=''): R.append(bool(c)); print('ok  ' if c else 'FAIL',n,x if not c else '',flush=True)
exe=os.path.join(cur,'core' if W else '','firefox.exe' if W else 'firefox'); ck('program',os.path.isfile(exe),os.listdir(cur))
pol=json.load(open(here+'/entry.json'))['entries'][0]['data']['files']['distribution/policies.json']; os.makedirs(os.path.dirname(exe)+'/distribution',exist_ok=True); open(os.path.dirname(exe)+'/distribution/policies.json','w').write(pol)
env={**os.environ,'PY':sys.executable}
def mod(*c): return json.loads(subprocess.run(['node',here+'/mock.mjs',data,here+'/index.js',json.dumps(c)],capture_output=True,text=True,env=env,check=True,encoding='utf-8').stdout)
o=mod({'id':'url','value':'http://localhost:8099/browse'},{'id':'title','value':'Fake'},{'id':'own'})
srv=subprocess.Popen([sys.executable,'serve.py'],cwd=here); prof=os.path.join(data,'profile')
# 1. the way OpenClient starts it: does the first program stay until Firefox closes?
p=subprocess.Popen([exe,'--wait-for-browser','--profile',prof,*o['pins']['fake']['args']]); time.sleep(25); ck('the started program stays open',p.poll() is None,p.poll())
def shot(n):
    if W: subprocess.run(['powershell','-c',f"Add-Type -A System.Windows.Forms,System.Drawing;$b=New-Object Drawing.Bitmap 1024,768;[Drawing.Graphics]::FromImage($b).CopyFromScreen(0,0,0,0,$b.Size);$b.Save('{n}.png')"])
    else: subprocess.run(['import','-window','root',n+'.png'])
shot('plain'); 
if W: subprocess.run(['taskkill','/F','/T','/IM','firefox.exe'],capture_output=True)
else: p.terminate()
time.sleep(4)
o2=Options(); o2.binary_location=exe
for a in ['-profile',prof,*o['pins']['fake']['args']]: o2.add_argument(a)
g=os.environ.get('GECKOWEBDRIVER'); gd=glob.glob(g+'/geckodriver*')[0] if g else None
d=webdriver.Firefox(options=o2,service=Service(gd,service_args=['--allow-system-access'],log_output='gecko.log')); time.sleep(5)
def chrome(js,*a):
    with d.context('chrome'): return d.execute_script(js,*a)
def js(c): return d.execute_script(c)
print('version',d.capabilities['browserVersion'])
print('addon',chrome('return (async()=>{const {AddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");const a=await AddonManager.getAddonByID("controls@openclient");return a&&[a.version,a.isActive,a.signedState]})()'))
def find(part):
    for h in d.window_handles:
        d.switch_to.window(h)
        if part in d.current_url: return True
ck('the tile opens its website',find('/browse'),[d.current_url]); 
for h in d.window_handles:
    if h!=d.current_window_handle: c=d.current_window_handle; d.switch_to.window(h); d.close(); d.switch_to.window(c)
ck('no address bar',chrome('const w=Services.wm.getMostRecentWindow("navigator:browser");return w.getComputedStyle(w.document.getElementById("navigator-toolbox")).visibility')=='collapse')
ck('policies',chrome('return Services.policies.status===Services.policies.ACTIVE && !Services.policies.isAllowed("appUpdate")'))
print('synthesizeMouseEvent',chrome('return [typeof window.synthesizeMouseEvent,typeof window.windowUtils.sendMouseEvent]'))
d.get('http://localhost:8099/generic'); time.sleep(2); js('ck.remove()')
def pads():
    def go(vendor,product,name):
        import evdev
        from evdev import UInput,ecodes as e,AbsInfo
        ab=lambda a,b:AbsInfo(0,a,b,0,0,0)
        return UInput({e.EV_KEY:[e.BTN_A,e.BTN_B,e.BTN_X,e.BTN_Y,e.BTN_TL,e.BTN_TR,e.BTN_SELECT,e.BTN_START,e.BTN_MODE,e.BTN_THUMBL,e.BTN_THUMBR],e.EV_ABS:[(e.ABS_X,ab(-32768,32767)),(e.ABS_Y,ab(-32768,32767)),(e.ABS_Z,ab(0,255)),(e.ABS_RX,ab(-32768,32767)),(e.ABS_RY,ab(-32768,32767)),(e.ABS_RZ,ab(0,255)),(e.ABS_HAT0X,ab(-1,1)),(e.ABS_HAT0Y,ab(-1,1))]},name=name,vendor=vendor,product=product,version=0x110),e
    for v,p_,n in [(0x045e,0x028e,'Microsoft X-Box 360 pad'),(0x28de,0x11ff,'Microsoft X-Box 360 pad 0')]:
        u,e=go(v,p_,n); time.sleep(1); subprocess.run('sudo chmod a+rw /dev/input/*',shell=True); time.sleep(2)
        def key(k,w=.6): u.write(e.EV_KEY,k,1);u.syn();time.sleep(.08);u.write(e.EV_KEY,k,0);u.syn();time.sleep(w)
        def hat(a,s,w=.6): u.write(e.EV_ABS,a,s);u.syn();time.sleep(.08);u.write(e.EV_ABS,a,0);u.syn();time.sleep(w)
        d.get('http://localhost:8099/generic'); time.sleep(2); js('ck.remove()')
        key(e.BTN_A); print(n,js('return [...navigator.getGamepads()].filter(Boolean).map(g=>[g.id,g.mapping,g.buttons.length,g.axes.length])'))
        for i in range(12):
            if js('return document.activeElement.localName')=='iframe': break
            hat(e.ABS_HAT0Y,1)
        key(e.BTN_A,1.2); d.switch_to.frame(0); ck(n+': D-pad and A press a button in a frame',js('return fb.textContent')=='Pressed true',js('return fb.textContent')); d.switch_to.default_content(); shot('pad%x'%v)
        d.get('http://localhost:8099/generic'); time.sleep(2); js('ck.remove()'); u.write(e.EV_ABS,e.ABS_RY,32767);u.syn();time.sleep(1.5);u.write(e.EV_ABS,e.ABS_RY,0);u.syn(); ck(n+': right stick scrolls',js('return scrollY')>100,js('return scrollY'))
        key(e.BTN_START,1); shot('menu%x'%v); key(e.BTN_B); u.close(); time.sleep(1)
if not W: pads()
# protected video: does Firefox fetch Widevine and make a session?
d.get('https://www.mozilla.org/robots.txt'); d.set_script_timeout(130)
r=d.execute_async_script('''const done=arguments[0];(async()=>{for(let i=0;i<24;i++){try{const a=await navigator.requestMediaKeySystemAccess("com.widevine.alpha",[{initDataTypes:["cenc"],videoCapabilities:[{contentType:'video/mp4; codecs="avc1.42E01E"',robustness:"SW_SECURE_DECODE"}]}]);await a.createMediaKeys();return "ok after "+i*5+" s"}catch(e){if(i==23)return String(e);await new Promise(r=>setTimeout(r,5000))}}})().then(done)'''); ck('Widevine works',r.startswith('ok'),r); print(r)
d.quit(); srv.kill(); print(sum(R),'of',len(R)); sys.exit(0 if all(R) else 1)
