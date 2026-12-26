import http.server,re,os
CSS='''<style>body{margin:0;background:#141414;color:#fff;font:16px sans-serif}header{position:fixed;top:0;left:0;right:0;height:56px;background:#000;z-index:5;display:flex;gap:20px;align-items:center;padding:0 30px}header a{color:#fff}
main{padding:80px 0 80px}h2{margin:20px 40px 8px}.lolomoRow{position:relative;overflow:hidden;height:150px;margin:0 40px}.slider-content{display:flex;transition:transform .5s;position:absolute;left:0}.slider-item{width:200px;flex:none;padding:0 4px;box-sizing:border-box}.slider-item a{display:grid;place-items:center;height:130px;background:#345;color:#fff}
.handle{position:absolute;top:0;height:130px;width:40px;background:#000a;color:#fff;z-index:2;border:0}.handleNext{right:0}.handlePrev{left:0}</style>'''
def browse():
    rows=''.join(f'<h2>Row {r}</h2><div class="lolomoRow"><button class="handle handlePrev" hidden aria-label="See previous titles">&lt;</button><div class="slider-content">'+''.join(f'<div class="slider-item"><a href="/watch/{r}{i:02}?t=1" aria-label="Title {r}{i:02}" tabindex="{0 if i<5 else -1}">Title {r}{i:02}</a></div>' for i in range(12))+'</div><button class="handle handleNext" aria-label="See more titles">&gt;</button></div>' for r in range(1,8))
    return CSS+f'''<title>Browse</title><header><a href="/generic">Home</a><a href="/browse?x=2">Series</a><button aria-label="Search" onclick="document.querySelector('#q').hidden=false;document.querySelector('#q').focus()">Search</button><input id=q type=text hidden></header><main>{rows}</main>
<script>for(const r of document.querySelectorAll('.lolomoRow')){{let p=0;const s=r.querySelector('.slider-content'),n=r.querySelector('.handleNext'),b=r.querySelector('.handlePrev');const go=d=>{{p=Math.max(0,p+d);s.style.transform=`translateX(${{-p*1000}}px)`;b.hidden=!p}};n.onclick=()=>go(1);b.onclick=()=>go(-1)}}</script>'''
def watch(i):
    return CSS+f'''<title>Watching {i}</title><style>#p{{position:fixed;inset:0}}video{{width:100%;height:100%;object-fit:fill}}#c{{position:absolute;bottom:20px;left:40px;display:none;gap:20px}}#p.show #c{{display:flex}}#c button{{width:120px;height:50px}}#s{{position:absolute;right:40px;bottom:120px}}</style>
<div id=p><video src=/v.webm autoplay></video><button id=s data-uia="player-skip-intro">Skip intro</button><div id=c><button id=play aria-label="Pause">pp</button><button aria-label="Subtitles" id=sub>sub</button><button id=full aria-label="Fullscreen">full</button></div></div>
<script>const v=document.querySelector('video'),p=document.querySelector('#p');let t;window.keys=[];
document.onkeydown=e=>{{keys.push(e.key+(e.isTrusted?'':'!'));if(e.key=='ArrowRight')v.currentTime+=10;if(e.key=='ArrowLeft')v.currentTime-=10}};
p.onmousemove=()=>{{p.classList.add('show');clearTimeout(t);t=setTimeout(()=>p.classList.remove('show'),3000)}};
full.onclick=()=>p.requestFullscreen().catch(e=>window.err=String(e));play.onclick=()=>v.paused?v.play():v.pause();s.onclick=()=>{{v.currentTime=60;s.remove()}};sub.onclick=()=>window.sub=1</script>'''
GEN=lambda port: CSS+f'''<title>Generic</title><header><a href="/browse">Browse</a><a href="/generic2">Other</a></header><main style="padding:80px 40px">
<div role=dialog aria-modal=true id=ck style="position:fixed;left:20%;right:20%;bottom:30px;background:#fff;color:#000;padding:20px;z-index:9"><p>Cookies?</p><button id=yes onclick="ck.remove()">Accept</button><button aria-label="Close" onclick="window.closed_=1;ck.remove()">x</button></div>
<div id=sc style="display:flex;overflow-x:auto;gap:10px;width:900px">{''.join(f'<a href="/title/{i}" style="flex:none;width:180px;height:100px;background:#543;color:#fff">Card {i}</a>' for i in range(15))}</div>
<form id=f onsubmit="event.preventDefault();window.sent=[u.value,w.value]"><p><input id=u type=text placeholder="E-mail"></p><p><input id=w type=password placeholder="Password"></p><button>Sign in</button></form>
<p><select id=sel aria-label="Season"><option>Season 1<option>Season 2<option>Season 3</select></p>
<iframe src="http://127.0.0.1:{port}/frame" style="width:500px;height:160px"></iframe>
<div style="height:1500px;background:linear-gradient(#222,#444)"></div><p><a href="/title/9" id=bottom>At the bottom</a></p></main>'''
FRAME='<body style="background:#262;color:#fff"><button id=fb onclick="this.textContent=\'Pressed \'+event.isTrusted">Frame button</button><p><input id=fi type=text placeholder="In the frame"></p>'
import queue
Q=queue.Queue()
PAD='''<title>pad</title><body>pad<script>(async()=>{const t=navigator.requestGamepadServiceTest();const M=location.hash.slice(1)||'standard';const i=await t.addGamepad('test',M=='none'?t.noMapping:t.standardMapping,t.noHand,17,8,0,0,0);document.title='ready';for(;;){const c=await (await fetch('/cmd')).json();for(const [k,a,b] of c){if(k=='b')await t.newButtonEvent(i,a,b,b);if(k=='a')await t.newAxisMoveEvent(i,a,b)}}})().catch(e=>document.title='ERR '+e)</script>'''
class H(http.server.BaseHTTPRequestHandler):
    def log_message(s,*a):pass
    def do_GET(s):
        p=s.path.split('?')[0]
        if p in('/cmd','/send'):
            if p=='/send':
                import urllib.parse,json as j; Q.put(j.loads(urllib.parse.unquote(s.path.split('?',1)[1]))); b=b'1'
            else:
                try: b=b'['+__import__('json').dumps(Q.get(timeout=20)).encode()+b']'
                except queue.Empty: b=b'[]'
            try:
                s.send_response(200);s.send_header('Content-Length',str(len(b)));s.end_headers();s.wfile.write(b)
            except Exception:pass
            return
        if p=='/v.webm':
            d=open('v.webm','rb').read();r=re.match(r'bytes=(\d+)-(\d*)',s.headers.get('Range','') or '')
            a=int(r[1]) if r else 0;b=int(r[2]) if r and r[2] else len(d)-1
            s.send_response(206 if r else 200);s.send_header('Content-Type','video/webm');s.send_header('Accept-Ranges','bytes')
            if r:s.send_header('Content-Range',f'bytes {a}-{b}/{len(d)}')
            s.send_header('Content-Length',str(b-a+1));s.end_headers()
            try:s.wfile.write(d[a:b+1])
            except Exception:pass
            return
        port=s.server.server_port
        h=browse() if p=='/browse' else watch(p[7:]) if p.startswith('/watch/') else GEN(port) if p=='/generic' else FRAME if p=='/frame' else PAD if p=='/pad' else CSS+f'<title>{p}</title><main style="padding:90px"><h1>{p}</h1><a href="/browse">more</a> <button onclick="window.played=event.isTrusted" style="height:40px">Play</button></main>'
        b=('<!doctype html><meta charset=utf-8>'+h).encode()
        s.send_response(200);s.send_header('Content-Type','text/html');s.send_header('Content-Length',str(len(b)));s.send_header('Permissions-Policy','gamepad=()')
        s.send_header('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-src http://127.0.0.1:*" if p!='/strict' else "default-src 'none'")
        s.end_headers();s.wfile.write(b)
if __name__=='__main__':http.server.ThreadingHTTPServer(('',8099),H).serve_forever()
