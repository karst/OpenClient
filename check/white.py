import json,time,urllib.request,subprocess,os,glob
v=json.load(urllib.request.urlopen('https://product-details.mozilla.org/1.0/firefox_versions.json'))['FIREFOX_ESR']
urllib.request.urlretrieve(f'https://archive.mozilla.org/pub/firefox/releases/{v}/win64/en-US/Firefox%20Setup%20{v}.exe','ff.exe'); subprocess.run(['7z','x','-offx','ff.exe'],stdout=subprocess.DEVNULL)
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from PIL import ImageGrab
B='{446900e4-71c2-419f-a6a7-df9c091e268b}'; U='uBlock0@raymondhill.net'
r=subprocess.run(['node','check/mock.mjs','d',os.path.abspath('check/index.js'),json.dumps(['refresh']+[{"id":"extensions","item":i,"value":True} for i in (B,U)])],capture_output=True,text=True,env={**os.environ,'PY':'python'}); print('MOCK',r.returncode,r.stderr[-300:])
o=Options(); o.binary_location=[os.path.join(a,'firefox.exe') for a,_,f in os.walk('ffx') if 'firefox.exe' in f][0]
for a in('-profile',os.path.abspath('d/profile'),'--kiosk'): o.add_argument(a)
for k,v in {'layers.d3d11.force-warp':True,'gfx.webrender.all':True,'gfx.webrender.software':False,'layers.acceleration.force-enabled':True,'gfx.webrender.software.d3d11':False,'gfx.webrender.dcomp-win.enabled':True,'gfx.webrender.compositor.force-enabled':True,'layout.css.devPixelsPerPx':'1.5'}.items(): o.set_preference(k,v)
d=webdriver.Firefox(options=o,service=Service(service_args=['--allow-system-access'])); d.set_script_timeout(20)
def ch(js,*a):
    with d.context('chrome'): return d.execute_script(js,*a)
def ach(js,*a):
    with d.context('chrome'): return d.execute_async_script(js,*a)
for i in range(40):
    time.sleep(2)
    if ch('return arguments[0].every(i=>WebExtensionPolicy.getByID(i)?.active)',[B,U]): break
time.sleep(10); d.get('https://example.com/'); time.sleep(3); os.makedirs('shots',exist_ok=True)
OPEN='const p=WebExtensionPolicy.getByID(arguments[0]).extension,m=p.manifest;openclientPad.open(p,(m.browser_action??m.action).default_popup)'
IN='const cb=arguments[arguments.length-1],b=document.querySelector("browser[webextension-view-type=popup]"),mm=b.messageManager;mm.addMessageListener("dbg",function f(m){mm.removeMessageListener("dbg",f);cb(m.data)});mm.loadFrameScript("data:,"+encodeURIComponent(`sendAsyncMessage("dbg",{url:content.location.href,vis:content.document.visibilityState,w:content.innerWidth,h:content.innerHeight,dpr:content.devicePixelRatio,text:content.document.body?.innerText?.slice(0,120),active:docShell.isActive??docShell.browsingContext.isActive})`),false)'
print('GFX',ch('return [Services.appinfo.OS,window.windowUtils.layerManagerType,innerWidth,innerHeight,devicePixelRatio]'))
for n,i in(('bitwarden',B),('ublock',U),('bitwarden2',B)):
    ch(OPEN,i)
    for s in (2,6): time.sleep(s if s==2 else 4); ImageGrab.grab().save(f'shots/{n}{s}.png')
    print('IN',n,ach(IN)); print('BOX',ch('const b=document.querySelector("browser[webextension-view-type=popup]"),r=b.getBoundingClientRect();return [r.x,r.y,r.width,r.height,b.docShellIsActive,b.renderLayers,b.hasLayers,b.isRemoteBrowser,b.remoteType]'))
    ch('document.querySelector("browser[webextension-view-type=popup]").parentNode.parentNode.dispatchEvent(new MouseEvent("mousedown"))'); time.sleep(1)
print('LOG',ch('return Services.console.getMessageArray().map(m=>m.message??String(m)).filter(x=>/openclient|0c1a5e0c|446900|bitwarden/i.test(x)&&!/Key event not/.test(x)).slice(-6).map(x=>x.slice(0,300))')); d.quit()
from PIL import Image
f=sorted(glob.glob('shots/*.png')); ims=[Image.open(x).convert('RGB').resize((700,int(700*Image.open(x).height/Image.open(x).width))) for x in f]; print('ORDER',f)
w=Image.new('RGB',(1400,ims[0].height*((len(ims)+1)//2)))
for k,im in enumerate(ims): w.paste(im,((k%2)*700,(k//2)*ims[0].height))
w.save('m.jpg',quality=60); import base64; b=base64.b64encode(open('m.jpg','rb').read()).decode()
for k in range(0,len(b),3000): print('IMG',b[k:k+3000])
