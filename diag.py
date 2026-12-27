import sys,re,json,time;sys.path.insert(0,'laptop')
import update_prices as u, israeli_prices as ilp
from israeli_prices.core.http import HttpClient
from concurrent.futures import ThreadPoolExecutor
a=ilp.get_adapter('rami-levy');a.client=HttpClient(timeout=90,retries=1)
seen=list(a.iter_files());print('newest stores file',[f.name for f in seen if f.name.lower().startswith('stores')][:3])
try:
    st=ilp.parse(a.download([f for f in seen if f.name.lower().startswith('stores')][0])).stores
    for s in st:
        if re.search('אינטרנט|אונליין|online|באר.שבע|משלוח',f'{s.name} {getattr(s,"city","")} {getattr(s,"address","")}',re.I) or str(s.store_id).lstrip('0')=='39':print('STORE',s.store_id,s.name,getattr(s,'city',''),getattr(s,'address',''))
except Exception as e:print('stores',e)
d,rows,_=u.backup('rami_levy');old={r[0]:r[6] for r in rows};print('backup',d,len(old))
pf={}
for f in seen:
    if f.name.lower().startswith('pricefull'):pf.setdefault(f.store_id,f)
def one(k):
    try:
        x={i.item_code.strip():float(i.price) for i in ilp.parse(a.download(pf[k])).items if i.price};c=[c for c in x if c in old]
        return k,len(x),len(c),sum(abs(x[i]-old[i])<.006 for i in c)
    except Exception as e:return k,0,0,0
r=[one(k) for k in pf];r.sort(key=lambda t:-(t[3]/(t[2] or 1)))
for t in r[:14]:print('MATCH',t[0],t[1],t[2],round(t[3]/(t[2] or 1),3),pf[t[0]].name)
