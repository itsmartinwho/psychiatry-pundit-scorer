import json, os, sys, urllib.request
ROOT='/Users/josequesada/Documents/Development/psych-forecast-ledger'
os.chdir(ROOT)
env=dict(l.strip().split('=',1) for l in open('/Users/josequesada/Documents/Development/jev-ultrafast/.env') if '=' in l and not l.startswith('#'))
KEY=env['TYPESAFE_API_KEY']

def jev(state, questions):
    body=json.dumps({"state":state,"model":"jev-latest","questions":questions}).encode()
    req=urllib.request.Request('https://api.typesafe.ai/v1/systemone', data=body, headers={'Authorization':f'Bearer {KEY}','Content-Type':'application/json'})
    with urllib.request.urlopen(req, timeout=120) as r: return json.load(r)

rules=json.load(open('data/rules/reason-codes.json'))
lex=json.load(open('data/rules/lexicon.json'))
areas=json.load(open('data/areas.json'))
ev={x['id']:x for x in json.load(open('data/registry/events.json'))}
out={x['event_id']:x for x in json.load(open('data/registry/outcomes.json'))}
st={}; it={}
for f in ['owen','angermayer','doblin']:
    for s in json.load(open(f'data/statements/{f}.json')): st[s['id']]=s
    for i in json.load(open(f'data/intake/{f}.json')): it[i['id']]=i

# ---------- A. intake ----------
admit_criteria={'ADMIT':'A checkable forecast: the forecaster asserts in their own voice that a specific observable thing will or will not happen, decided by a third party, inside the five areas, and not already publicly decided on the statement date.'}
for r in rules['not_admitted']:
    if r['code'] in ('DUPLICATE','PARAPHRASE'): continue
    admit_criteria[r['code']]=r['label']+': '+r['test']
bin_criteria={b['bin']: f"{b['label']} (p={b['p']}): phrases such as "+', '.join(b['phrases'][:8]) for b in lex['bins']}

admitted=['owen-0070','owen-1090','owen-1072','owen-0455','owen-0420','owen-1101']
codes_wanted=['CONTROL','VAGUE','NORMATIVE','THIRD_PARTY','KNOWN','SATIRE','OUT_OF_AREA','NOT_FORECAST']
picked=[]
for c in codes_wanted:
    for s in st.values():
        if s['status']=='not_admitted' and s.get('reason_code')==c and 60<len(s['quote'])<260 and s['forecaster']=='owen':
            picked.append(s['id']); break
cases=admitted+picked
print('== A. INTAKE: %d statements =='%len(cases))
hits_admit=hits_bin=hits_assert=n_bin=0
for sid in cases:
    s=st[sid]; item=it.get(sid)
    state={'forecaster':s['forecaster'],'statement_date':s['statement_date'],'quote':s['quote'],'context':s.get('context'),'source_title':s['source']['title'],'area_definitions':areas}
    qs={'admit':{'type':'choice','instructions':'Apply the intake rule to `quote` (read `context` only to fix referents). Pick ADMIT if the statement is a scorable forecast, else the one reason code whose test it fails first.','criteria':admit_criteria},
        'bin':{'type':'choice','instructions':'Which lexicon bin does the strongest hedging phrase in the `quote` sentence belong to? Judge the words used, not the tone. A stated number takes its own bin.','criteria':bin_criteria}}
    if item and item.get('event_id'):
        e=ev[item['event_id']]
        state['event_proposition']=e['proposition']
        qs['asserts']={'type':'noul','instructions':'Does the forecaster in `quote` assert that `event_proposition` WILL happen (yes), rather than deny it or predict it will NOT happen (no)?'}
    r=jev(state,qs)['answers']
    truth_admit='ADMIT' if s['status']=='admitted' else s.get('reason_code')
    ok1=r['admit']['choice']==truth_admit; hits_admit+=ok1
    line=f"{sid:12} admit: truth={truth_admit:12} jev={r['admit']['choice']:12} p={r['admit']['probabilities'][r['admit']['choice']]:.2f} conf={r['admit']['confidence']:.2f} {'OK' if ok1 else 'MISS'}"
    if item:
        n_bin+=1; ok2=r['bin']['choice']==item['bin']; hits_bin+=ok2
        line+=f" | bin: truth={item['bin']} jev={r['bin']['choice']} p={r['bin']['probabilities'][r['bin']['choice']]:.2f} {'OK' if ok2 else 'MISS'}"
        if 'asserts' in r:
            ok3=(r['asserts']['noul']>0.5)==item['asserts']; hits_assert+=ok3
            line+=f" | asserts: truth={item['asserts']} jev={r['asserts']['noul']:.2f} {'OK' if ok3 else 'MISS'}"
    print(line); print('     quote:',s['quote'][:150].replace('\n',' '))
    if not ok1: print('     jev dist:', {k:round(v,2) for k,v in sorted(r['admit']['probabilities'].items(), key=lambda kv:-kv[1])[:3]})
print(f"admit {hits_admit}/{len(cases)}  bin {hits_bin}/{n_bin}  asserts {hits_assert}/{sum(1 for c in admitted if it.get(c))}")

# ---------- B. resolution ----------
events=['E-0001','E-0002','E-0005','E-0008']
# add two more not_occurred with >=3 evidence and one unresolvable
for eid,o in out.items():
    if o['state']=='not_occurred' and len(o['evidence'])>=3 and eid not in events and len(events)<6: events.append(eid)
for eid,o in out.items():
    if o['state']=='unresolvable': events.append(eid); break
print('\n== B. RESOLUTION: %d events =='%len(events))
hs=hd=0; nd=0
for eid in events:
    e=ev[eid]; o=out[eid]
    evid=[{k:v for k,v in x.items() if k in ('title','publisher','date')} for x in o['evidence']]
    dates=sorted({x['date'] for x in o['evidence'] if x.get('date')})
    state={'event':{'title':e['title'],'proposition':e['proposition'],'criterion':e['criterion'],'resolution_source':e['resolution_source']['name']},'checked_through':o['checked_through'],'evidence_found':evid}
    qs={'state':{'type':'choice','instructions':'Using only `evidence_found`, judge whether `event.proposition` had become true as defined by `event.criterion` as of `checked_through`.','criteria':{'occurred':'The evidence shows the proposition became true as the criterion defines it.','not_occurred':'The evidence shows the proposition had not become true as of checked_through (pending reviews, complete response letters, advisory votes, filings and designations do not count).','unresolvable':'The named source has stopped publishing or the criterion cannot be applied to the evidence.'}}}
    if dates:
        qs['date']={'type':'choice','instructions':'If the proposition occurred, which of these dates is the first date it became true as the criterion defines it? Pick none if it did not occur.','criteria':{**{d:f'Evidence dated {d}' for d in dates},'none':'Did not occur or no listed date fits.'}}
    r=jev(state,qs)['answers']
    ok=r['state']['choice']==o['state']; hs+=ok
    line=f"{eid} truth={o['state']:13} jev={r['state']['choice']:13} p={r['state']['probabilities'][r['state']['choice']]:.2f} conf={r['state']['confidence']:.2f} {'OK' if ok else 'MISS'}"
    if 'date' in r:
        nd+=1; td=o['date'] or 'none'; okd=r['date']['choice']==td; hd+=okd
        line+=f" | date truth={td} jev={r['date']['choice']} p={r['date']['probabilities'][r['date']['choice']]:.2f} {'OK' if okd else 'MISS'}"
    print(line); print('    ',e['title'][:110])
    if not ok: print('     jev dist:', {k:round(v,2) for k,v in r['state']['probabilities'].items()})
print(f"state {hs}/{len(events)}  date {hd}/{nd}")
