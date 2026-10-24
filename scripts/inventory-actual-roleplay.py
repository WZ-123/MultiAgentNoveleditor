# coding: utf-8
from pathlib import Path
import json,datetime,os
ROOT=Path(__file__).resolve().parent.parent
OUT=Path(os.environ.get('MANA_ACTUAL_EVIDENCE_ROOT',str(ROOT/'artifacts/chat-chain-audit/white-nights-auto-actual-2026-10-25')))
roots=[ROOT/'artifacts/chat-chain-audit/white-nights-auto-actual-2026-10-24',OUT]
rows=[]
for base in roots:
 for f in sorted(base.glob('*/result.json')):
  if not f.parent.name.startswith(('attempt-','batch-')):continue
  r=json.loads(f.read_text());calls=r.get('calls',[]);exp=r.get('experiment',{})
  rows.append(dict(file=os.path.relpath(f,OUT),passed=r.get('passed',False),status=r.get('status'),error=r.get('error'),calls=len(calls),generationRequests=len(r.get('generationRequests',[])),summedCallMilliseconds=sum(c.get('durationMs',0) for c in calls),startedAt=exp.get('startedAt'),finishedAt=exp.get('finishedAt'),modelIds=sorted(set(g['model'] for g in r.get('generationRequests',[]))),efforts=sorted(set(g['effort'] for g in r.get('generationRequests',[]))),monetaryCost=exp.get('monetaryCost')))
(OUT/'run-inventory.json').write_text(json.dumps(dict(attempts=rows,totalCalls=sum(x['calls'] for x in rows),totalGenerationRequests=sum(x['generationRequests'] for x in rows),monetaryCost=None,notes='Includes failed attempts; summed call milliseconds are not wall-clock latency. Usage/prices unavailable; no inferred money.'),ensure_ascii=False,indent=2)+'\n')
print('Archived',len(rows),'runs;',sum(x['calls'] for x in rows),'calls;',sum(x['generationRequests'] for x in rows),'generation requests')
