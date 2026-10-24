"""Sampler receipts, lengths and matching only; no automatic literary verdict."""
from pathlib import Path
import json, re, difflib, hashlib, sys
base=Path(__file__).resolve().parent.parent/'artifacts/style-imitation-audit'
sample=sys.argv[1] if len(sys.argv)>1 else 'aq'
assert sample in ['aq','qing']
out=base/('top-p-2026-10-23' if '--top-p-only' in sys.argv else 'sampling-isolated-2026-10-23' if '--isolated' in sys.argv else 'sampling-2026-10-23')
if sample=='qing': out=out/'qing'
receipt=json.loads((out/'experiment.json').read_text())
input_data=json.loads((out/'input.json').read_text())
reference=json.loads((base/f'prompt-ab-2026-10-23/deepseek-flash-{sample}/new-input.json').read_text())
assert input_data==reference
assert hashlib.sha256(json.dumps(input_data,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()==receipt['inputHashes']['text']
def tokens(text):
    for char,replacement in [('’',"'"),('“','"'),('”','"'),('「','"'),('」','"'),('『','"'),('』','"')]:
        text=text.replace(char,replacement)
    return re.findall(r"[A-Za-z]+(?:'[A-Za-z]+)?|[\u3400-\u9fff]|[^\w\s]",text.lower())
rows=[]
wire_controls=[]
for draw in receipt['draws']:
    row=dict(draw)
    path=out/(draw['id']+'-prose.md')
    if path.exists():
        text=path.read_text();a=tokens(text)
        assert hashlib.sha256(text.encode()).hexdigest()==draw['sha256']
        row['lengthRequirementMet']=1800<=draw['cjk']<=2400
        for kind in ['training','target']:
            b=tokens((base/'sources'/(sample+'-'+kind+'.txt')).read_text())
            blocks=difflib.SequenceMatcher(None,a,b,autojunk=False).get_matching_blocks()
            row[kind]={'longestContinuousMatchUnits':max(x.size for x in blocks),'orderedMatchingFraction':round(sum(x.size for x in blocks)/max(1,len(a)),4)}
    rows.append(row)
    wire_file=out/(draw['id']+'-wire-input.json')
    if wire_file.exists():
        wire=json.loads(wire_file.read_text())
        wire['input']=[{k:v for k,v in item.items() if k!='id'} for item in wire['input']]
        wire_controls.append(hashlib.sha256(json.dumps(wire,ensure_ascii=False,sort_keys=True).encode()).hexdigest())
if '--top-p-only' in sys.argv:
    assert len(set(wire_controls))<=1, 'Actual upstream input changed beyond random message IDs'
    assert all(r['reasoning']['effort']=='max' and r.get('thinking',{}).get('type')!='disabled' and 'temperature' not in r and r['toolCount']==0 for r in receipt['requests'])
result={'status':receipt['status'],'draws':rows,'actualUpstreamRequests':len(receipt['requests']),'newUpstreamRequests':sum('reusedFrom' not in r for r in receipt['requests']),'completedDraws':sum(r['status']=='completed' for r in rows),'failedDraws':sum(r['status']=='failed' for r in rows),'uniqueWireInputHashesExcludingMessageIds':sorted(set(wire_controls)),'warning':'Small exploratory samples; not statistical proof or an automatic style grade.'}
(out/'results.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
print(json.dumps([{k:r.get(k) for k in ['id','status','cjk','lengthRequirementMet']} for r in rows],ensure_ascii=False,indent=2))
