import json,time,urllib.request,subprocess,os,sys,threading,http.server,io,zipfile,shutil,tarfile
WIN=os.name=='nt'; A=os.path.abspath
v=json.load(urllib.request.urlopen('https://product-details.mozilla.org/1.0/firefox_versions.json'))['FIREFOX_ESR']; B=f'https://archive.mozilla.org/pub/firefox/releases/{v}/'
if WIN:
    urllib.request.urlretrieve(B+f'win64/en-US/Firefox%20Setup%20{v}.exe','ff.exe'); subprocess.run(['7z','x','-offx','ff.exe'],stdout=subprocess.DEVNULL); FF=A('ffx/core/firefox.exe')
else:
    urllib.request.urlretrieve(B+f'linux-x86_64/en-US/firefox-{v}.tar.xz','ff.tar.xz'); tarfile.open('ff.tar.xz').extractall('.',filter='tar'); FF=A('firefox/firefox')
D=json.load(open('check/def.json'))
for n,t in D['data']['files'].items(): p=os.path.join(os.path.dirname(FF),n); os.makedirs(os.path.dirname(p),exist_ok=True); open(p,'w').write(t)
b=io.BytesIO(); z=zipfile.ZipFile(b,'w'); z.writestr('g/Game.exe',os.urandom(12_000_000)); z.close(); ZIP=b.getvalue()
ROOT='http://127.0.0.1:8765/'; log=[]
class H(http.server.BaseHTTPRequestHandler):
    def log_message(s,*a):pass
    def do_GET(s):
        log.append((s.path,s.headers.get('User-Agent','')))
        if s.path.startswith('/page/'):
            k=s.path.split('/')[2]; h=f'<title>Page</title><a id=b href="/download2439.mediafire.com/xx/{k}/Pokemon+Unbreakable+Ties+New+Version+0.2.zip">Download</a><script>setTimeout(()=>b.click(),4000)</script>'.encode()
            s.send_response(200);s.send_header('Content-Type','text/html');s.send_header('Content-Length',str(len(h)));s.end_headers();s.wfile.write(h);return
        if 'mediafire' in s.path:
            s.send_response(200);s.send_header('Content-Type','application/zip');s.send_header('Content-Disposition','attachment; filename="Pokemon Unbreakable Ties New Version 0.2.zip"');s.send_header('Content-Length',str(len(ZIP)));s.end_headers()
            try:
                for i in range(0,len(ZIP),400_000): s.wfile.write(ZIP[i:i+400_000]); time.sleep(.3)
            except OSError: log.append(('stopped',''))
            return
        s.send_response(404);s.send_header('Content-Length','0');s.end_headers()
threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1',8765),H).serve_forever,daemon=True).start()
r=subprocess.run(['node','check/mock.mjs','d',A('check/index.js'),'["refresh"]'],capture_output=True,text=True,env={**os.environ,'PY':sys.executable}); print('MOCK',r.returncode,r.stderr[-400:])
env={**os.environ,**D['data']['env'],**(D['data']['os_env'].get('linux',{}) if not WIN else {})}
DL=os.path.join(os.path.expanduser('~'),'Downloads'); ls=lambda p:[(f,os.path.getsize(os.path.join(p,f))) for f in os.listdir(p)] if os.path.isdir(p) else None
def main(key): return subprocess.Popen([FF]+[a.replace('{data}',A('d')) for a in D['data']['args']]+[ROOT+f'page/{key}/'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
def kill():
    if WIN: subprocess.run(['taskkill','/F','/IM','firefox.exe'],capture_output=True)
    else: subprocess.run(['pkill','-9','-f',os.path.dirname(FF)])
    time.sleep(2)
ok=True
def check(n,c,x=''):
    global ok; ok&=bool(c); print('OK  ' if c else 'FAIL',n,x)
# 1. another file than the one we wait for stays a normal download
os.makedirs('d/OpenClient',exist_ok=True); ask=lambda k,at:json.dump({'start':ROOT+'download','key':k,'at':at},open('d/OpenClient/download.json','w'))
now=int(time.time()*1000); ask('wanted',now); p=main('another'); time.sleep(30)
check('another file stays normal',p.poll() is None and not os.path.exists('d/OpenClient/download-found.json')); print('  downloads',ls(DL)); kill()
shutil.rmtree(DL,ignore_errors=True)
# 2. the one that we wait for
log.clear(); p=main('wanted'); t=time.time()
while p.poll() is None and time.time()-t<60: time.sleep(.2)
check('Firefox closes by itself',p.poll() is not None,f'after {time.time()-t:.1f}s, code {p.poll()}')
f=json.load(open('d/OpenClient/download-found.json')) if os.path.exists('d/OpenClient/download-found.json') else None
check('tells which file',f and f['at']==now and f['total']==len(ZIP) and '/wanted/' in f['url'],f); check('nothing left in Downloads',not ls(DL),ls(DL))
if not f: kill(); sys.exit(1)
# 3. on without a window, while you use Firefox yourself
m=main('nothing-'); time.sleep(3)
w=A('w é'); to=os.path.join(w,'file'); prof=os.path.join(w,'profile'); [os.makedirs(x) for x in (to,prof)]
for n,x in D['download']['files'].items(): open(os.path.join(prof,n),'w',encoding='utf8').write(x.replace('"{to}"',json.dumps(to,ensure_ascii=False)))
log.clear(); q=subprocess.Popen([FF]+[a.replace('{profile}',prof) for a in D['download']['args']]+[f['url']],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); t=time.time(); sizes=[]; good=False
while time.time()-t<60:
    time.sleep(.5); l=ls(to); sizes.append(max([s for _,s in l],default=0))
    for n,_ in l:
        if n.endswith('.zip'):
            try: good=len(zipfile.ZipFile(os.path.join(to,n)).namelist())==1
            except Exception: pass
    if good: break
check('downloads without a window',good,f'{time.time()-t:.1f}s {l}'); g=[s for s in sizes if 0<s<len(ZIP)]; check('grows on the way',len(set(g))>5,sorted(set(g))[:8])
check('your own Firefox stays open',m.poll() is None); print('  asked',[x for x in log if 'mediafire' in x[0]])
kill(); shutil.rmtree(w,ignore_errors=True); check('can be cleaned up',not os.path.exists(w)); sys.exit(0 if ok else 1)
