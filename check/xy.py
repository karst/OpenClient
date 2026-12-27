import json,time,urllib.request,subprocess,os,tarfile,http.server,threading
v=json.load(urllib.request.urlopen('https://product-details.mozilla.org/1.0/firefox_versions.json'))['FIREFOX_ESR']
urllib.request.urlretrieve(f'https://archive.mozilla.org/pub/firefox/releases/{v}/linux-x86_64/en-US/firefox-{v}.tar.xz','ff.tar.xz'); tarfile.open('ff.tar.xz').extractall('.',filter='tar')
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from evdev import UInput,ecodes as e,AbsInfo
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(s): s.send_response(200);s.end_headers();s.wfile.write(b'<title>x</title>hi')
    def log_message(s,*a):pass
threading.Thread(target=http.server.HTTPServer(('',8099),H).serve_forever,daemon=True).start()
o=Options();o.binary_location='firefox/firefox';d=webdriver.Firefox(options=o);d.get('http://localhost:8099/')
ab=lambda a,b:AbsInfo(0,a,b,0,0,0)
K=[e.BTN_A,e.BTN_B,e.BTN_X,e.BTN_Y,e.BTN_TL,e.BTN_TR,e.BTN_SELECT,e.BTN_START,e.BTN_MODE,e.BTN_THUMBL,e.BTN_THUMBR]
for ven,pro,name in[(0x28de,0x11ff,'Microsoft X-Box 360 pad 0'),(0x045e,0x028e,'Microsoft X-Box 360 pad'),(0x28de,0x1205,'Steam Deck'),(0x054c,0x0ce6,'DualSense'),(0x1234,0x5678,'Unknown')]:
    u=UInput({e.EV_KEY:K,e.EV_ABS:[(e.ABS_X,ab(-32768,32767)),(e.ABS_Y,ab(-32768,32767)),(e.ABS_Z,ab(0,255)),(e.ABS_RX,ab(-32768,32767)),(e.ABS_RY,ab(-32768,32767)),(e.ABS_RZ,ab(0,255)),(e.ABS_HAT0X,ab(-1,1)),(e.ABS_HAT0Y,ab(-1,1))]},name=name,vendor=ven,product=pro,version=0x110)
    time.sleep(1);subprocess.run('sudo chmod a+rw /dev/input/*',shell=True);time.sleep(2);r={}
    for n,k in(('A',e.BTN_A),('B',e.BTN_B),('X',e.BTN_X),('Y',e.BTN_Y),('LB',e.BTN_TL),('RB',e.BTN_TR),('select',e.BTN_SELECT),('start',e.BTN_START)):
        u.write(e.EV_KEY,k,1);u.syn();time.sleep(.3);r[n]=d.execute_script('return [...navigator.getGamepads()].filter(Boolean).flatMap(g=>g.buttons.flatMap((b,i)=>b.pressed?[i]:[]))');u.write(e.EV_KEY,k,0);u.syn();time.sleep(.2)
    print('PAD',name,d.execute_script('return [...navigator.getGamepads()].filter(Boolean).map(g=>g.id+" "+g.mapping)'),r,flush=True);u.close();time.sleep(1)
d.quit()
