import json,urllib.request as u
G=lambda p:json.load(u.urlopen(u.Request('https://addons.mozilla.org/api/v5/addons/'+p,headers={'User-Agent':'curl/8'})))
for s in 'ublock-origin bitwarden-password-manager sponsorblock return-youtube-dislikes consent-o-matic istilldontcareaboutcookies darkreader dearrow streaming-enhanced netflix-prime-auto-skip youtube-nonstop youtube-no-translation unhook blocktube enhancer-for-youtube youtube-recommended-videos'.split():
    try:
        a=G('addon/'+s+'/?lang=en-US'); v=a['current_version']; print('AMO',json.dumps({'slug':s,'guid':a['guid'],'name':a['name']['en-US'] if isinstance(a['name'],dict) else a['name'],'users':a['average_daily_users'],'rating':a['ratings']['average'],'upd':a['last_updated'][:10],'promo':a.get('promoted'),'lic':(v.get('license') or {}).get('slug'),'src':(a.get('homepage')or{}).get('url'),'perm':v['file']['permissions'][:8],'url':v['file']['url']}),flush=True)
    except Exception as e: print('AMO',s,e)
for q in ('netflix skip intro','streaming auto skip prime disney','youtube are you still watching','crunchyroll skip'):
    print('FIND',q,[(x['slug'],x['average_daily_users'],x['last_updated'][:10]) for x in G('search/?app=firefox&type=extension&sort=users&page_size=6&q='+q.replace(' ','+'))['results']])
