
import json,time,urllib.request,subprocess,os,ctypes,struct,zlib,http.server,threading
from ctypes import wintypes as W
v=json.load(urllib.request.urlopen('https://product-details.mozilla.org/1.0/firefox_versions.json'))['FIREFOX_ESR']
urllib.request.urlretrieve(f'https://archive.mozilla.org/pub/firefox/releases/{v}/win64/en-US/Firefox%20Setup%20{v}.exe','ff.exe'); subprocess.run(['7z','x','-offx','ff.exe'],stdout=subprocess.DEVNULL)
def png(n,c):
    raw=b''.join(b'\0'+bytes(c)*n for _ in range(n)); k=lambda t,d:struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d))
    return b'\x89PNG\r\n\x1a\n'+k(b'IHDR',struct.pack('>IIBBBBB',n,n,8,6,0,0,0))+k(b'IDAT',zlib.compress(raw))+k(b'IEND',b'')
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(s):
        p=s.path; b,t=(png(180,(255,0,200,255)),'image/png') if 'apple' in p else (png(32,(0,255,0,255)),'image/png') if 'small' in p else (b'<title>Site</title><link rel=icon sizes=32x32 href=/small.png><link rel=apple-touch-icon sizes=180x180 href=/apple.png>hi','text/html')
        s.send_response(200);s.send_header('Content-Type',t);s.send_header('Content-Length',str(len(b)));s.end_headers();s.wfile.write(b)
    def log_message(s,*a):pass
threading.Thread(target=http.server.ThreadingHTTPServer(('',8099),H).serve_forever,daemon=True).start()
s=open('check/index.js',encoding='utf8').read(); a='return true;\\n            } catch (e) { Cu.reportError(e); }'; assert s.count(a)==1 # DEBUG
s=s.replace(a,"L('done '+url); return true;\\n            } catch (e) { L(e+' '+url.slice(0,80)); }"); b='const w = top();\\n          for (const url of'; assert s.count(b)==1; s=s.replace(b,"const L=(x)=>IOUtils.writeUTF8('C:\\\\\\\\Users\\\\\\\\Public\\\\\\\\log.txt',x+'\\\\n',{mode:'appendOrCreate'}); L('called '+urls.join()); const w = top(); for (const url of"); open('check/index.js','w',encoding='utf8').write(s)
r=subprocess.run(['node','check/mock.mjs','d',os.path.abspath('check/index.js'),'["refresh"]'],capture_output=True,text=True,env={**os.environ,'PY':'python'}); print('MOCK',r.returncode,r.stderr[-400:])
u=ctypes.windll.user32; g=ctypes.windll.gdi32
u.SendMessageW.restype=ctypes.c_void_p; u.SendMessageW.argtypes=[W.HWND,W.UINT,ctypes.c_void_p,ctypes.c_void_p]
u.GetDC.restype=ctypes.c_void_p; u.GetDC.argtypes=[ctypes.c_void_p]; g.CreateCompatibleDC.restype=ctypes.c_void_p; g.CreateCompatibleDC.argtypes=[ctypes.c_void_p]; g.CreateCompatibleBitmap.restype=ctypes.c_void_p; g.CreateCompatibleBitmap.argtypes=[ctypes.c_void_p,ctypes.c_int,ctypes.c_int]; g.SelectObject.argtypes=[ctypes.c_void_p,ctypes.c_void_p]; u.DrawIconEx.argtypes=[ctypes.c_void_p,ctypes.c_int,ctypes.c_int,ctypes.c_void_p,ctypes.c_int,ctypes.c_int,W.UINT,ctypes.c_void_p,W.UINT]; g.GetPixel.argtypes=[ctypes.c_void_p,ctypes.c_int,ctypes.c_int]; g.GetPixel.restype=W.DWORD
def icons():
    out=[]
    def cb(h,_):
        c=ctypes.create_unicode_buffer(80); u.GetClassNameW(h,c,80)
        if c.value=='MozillaWindowClass' and u.IsWindowVisible(h):
            t=ctypes.create_unicode_buffer(80); u.GetWindowTextW(h,t,80); i=u.SendMessageW(h,0x7F,1,None)
            if i:
                s=u.GetDC(None); m=g.CreateCompatibleDC(s); b=g.CreateCompatibleBitmap(s,32,32); g.SelectObject(m,b); u.DrawIconEx(m,0,0,i,32,32,0,None,3); q=g.GetPixel(m,16,16); out.append((t.value,'rgb %d,%d,%d'%(q&255,q>>8&255,q>>16&255)))
            else: out.append((t.value,'no own icon'))
        return True
    P=ctypes.WINFUNCTYPE(W.BOOL,W.HWND,W.LPARAM); u.EnumWindows(P(cb),0); return out
U='moz-extension://0c1a5e0c-2f5b-4b52-9d1e-6f70656e636c/'
exe=[os.path.join(r,'firefox.exe') for r,_,f in os.walk('ffx') if 'firefox.exe' in f][0]
for n,a in(('tile',U+'open.html#url=http%3A%2F%2Flocalhost%3A8099%2F&name=Site'),('browser',U+'start.html')):
    p=subprocess.Popen([exe,'--wait-for-browser','--kiosk','--profile',os.path.abspath('d/profile'),a])
    for i in range(6): time.sleep(5); print('ICON',n,(i+1)*5,icons(),flush=True)
    subprocess.run('taskkill /f /im firefox.exe',shell=True,capture_output=True); time.sleep(3)
    print('LOG',open(r'C:\Users\Public\log.txt').read() if os.path.exists(r'C:\Users\Public\log.txt') else 'nothing')
