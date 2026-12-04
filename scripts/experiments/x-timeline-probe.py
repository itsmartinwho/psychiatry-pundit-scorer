"""X timeline probe: how far back does the free FxTwitter profile endpoint reach, and how reliable is it?
An experiment, not a pipeline step: the endpoint is an unofficial proxy, about 40 percent of calls fail and are
retried, and depth beyond the pages requested here is untested. Exa dropped X in July 2026, so the choices for a
full archive are this, a paid scraper (about $0.15 per 1,000 posts) or the official API ($0.005 per post read).

usage: python3 scripts/experiments/x-timeline-probe.py <handle> <max-pages>   (writes fx-<handle>-timeline.json in the cwd)
"""
import json,sys,time,subprocess,urllib.parse
h=sys.argv[1]; maxpages=int(sys.argv[2]); out=[]; cur=None; seen=set(); fails=0; calls=0
def get(u):
    global fails,calls
    for a in range(5):
        calls+=1
        r=subprocess.run(['curl','-s','-m','30',u],capture_output=True,text=True).stdout
        try:
            d=json.loads(r)
            if d.get('code')==200 and d.get('results'): return d
        except Exception: pass
        fails+=1; time.sleep(2+2*a)
    return None
for p in range(maxpages):
    u=f'https://api.fxtwitter.com/2/profile/{h}/statuses'+(f'?cursor={urllib.parse.quote(cur)}' if cur else '')
    d=get(u)
    if not d: break
    new=[t for t in d['results'] if t.get('id') not in seen]
    for t in new: seen.add(t['id'])
    out+=new; cur=(d.get('cursor') or {}).get('bottom')
    if not new or not cur: break
    time.sleep(1)
json.dump([{'id':t['id'],'url':t['url'],'ts':t.get('created_timestamp'),'text':t.get('text'),'author':(t.get('author') or {}).get('screen_name'),'reply':bool(t.get('replying_to'))} for t in out],open(f'fx-{h}-timeline.json','w'))
own=[t for t in out if (t.get('author') or {}).get('screen_name','').lower()==h.lower()]
ds=sorted(t.get('created_timestamp') or 0 for t in own)
f=lambda x: time.strftime('%Y-%m-%d',time.gmtime(x))
print(h,'pages',p+1,'calls',calls,'failed calls',fails,'statuses',len(out),'own',len(own),'range',f(ds[0]) if ds else None,f(ds[-1]) if ds else None)
