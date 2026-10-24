from pathlib import Path
import json,hashlib,re
root=Path(__file__).resolve().parent.parent/'artifacts/chat-chain-audit/white-nights-first-night-2026-10-24'
live=root/'live-corrected'; load=lambda p:json.loads(p.read_text())
r=load(live/'result.json'); facts=load(root/'facts.json'); source=(root/'first-night-source.txt').read_text();training=(root/'style-training.txt').read_text()
assert hashlib.sha256(json.dumps(facts,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()==r['factsHash']
assert len(facts)==53 and len({f['id']for f in facts})==53
assert [f['sourceParagraph']for f in facts]==[f'P{i:03d}'for i in range(1,54)]
assert source.startswith('# 第一夜') and '# 第一夜' not in training and training.startswith('# 第二夜')
assert r['model']=='gpt-6-luna' and r['effort']=='max'
assert all(x['model']=='gpt-6-luna' and x['effort']=='max'for x in r['generationRequests'])
assert len(r['variants'])==3 and all(v['passed']for v in r['variants'])
inputs=[load(live/(v['name']+'-input.json')) for v in r['variants']]
assert inputs[0]['facts']==inputs[1]['facts']==inputs[2]['facts']
assert inputs[0]['perceptions']==inputs[1]['perceptions']==inputs[2]['perceptions']
assert inputs[0]['request']==inputs[1]['request']==inputs[2]['request']
styles=[i['snapshot']['input']['referenceContext']['sharedSources'] for i in inputs]
assert styles[1]==styles[2] and styles[0]!=styles[1]
for inp in inputs:
 shared=inp['snapshot']['input']['referenceContext']['sharedSources']
 assert all(s['resourceRef']=='style:memory'for s in shared)
 assert inp['recorderCharacters']<24000
 assert source.strip() not in json.dumps(inp,ensure_ascii=False)
for v in r['variants']:
 s=load(live/(v['name']+'-session.json'))
 assert s['creationProtocolVersion']==1 and s['status']=='ready'
 assert bool(s.get('composition'))==(v['architecture']=='composition_writer')
 p=live/(v['name']+'.md');assert p.read_text()==s['candidate']['contents']['chapter:chapter-002.md']
for call in live.glob('call-*-output.json'):
 assert not any(item.get('type') in ['commandExecution','mcpToolCall','webSearch','fileChange','dynamicToolCall','collabAgentToolCall'] for item in load(call).get('items',[]))
assert all(c.get('isolatedIdentity') for c in r['calls'] if c['purpose'] in ['roleplay_author','roleplay_composition'])
assert r.get('temporaryDataRemoved') is True
summary={'checks':'passed','variants':[{k:v.get(k)for k in ['name','han','lengthTargetMet','durationMs','factsHash','styleHash']}for v in r['variants']],'allRequests6LunaMax':True,'sameFactsAndPerceptionsAndRequirements':True,'sameStyleForTwoStyledVariants':True,'originalFirstNightNotInWriterInput':True,'fullRecorderUnderReadThreshold':True,'caveat':'技术与实验控制检查，不是文学质量结论或自主角色整链验收'}
(root/'contract-checks.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2)+'\n');print(json.dumps(summary,ensure_ascii=False))
