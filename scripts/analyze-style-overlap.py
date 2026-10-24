from pathlib import Path
import json,re,difflib
base=Path(__file__).resolve().parent.parent/'artifacts/style-imitation-audit'
manifest=json.loads((base/'sources/manifest.json').read_text())
rows=[]
for prose in sorted(base.glob('*/prose.md')):
 name=prose.parent.name
 sample=next((m['id'] for m in manifest if '-'+m['id']+'-' in name),None)
 if not sample:continue
 text=prose.read_text()
 def tokens(t):
  t=t.replace('’',"'").replace('“','"').replace('”','"').replace('「','"').replace('」','"').replace('『','"').replace('』','"')
  return re.findall(r"[A-Za-z]+(?:'[A-Za-z]+)?|[\u3400-\u9fff]|[^\w\s]",t.lower()) if sample not in ['alice','austen'] else re.findall(r"[A-Za-z]+(?:'[A-Za-z]+)?",t.lower())
 a=tokens(text);result={'id':name,'unit':'English word' if sample in ['alice','austen'] else 'CJK character / word / punctuation','proseUnits':len(a)}
 for kind in ['training','target']:
  b=tokens((base/'sources'/f'{sample}-{kind}.txt').read_text());s=difflib.SequenceMatcher(None,a,b,autojunk=False);blocks=s.get_matching_blocks();m=max(blocks,key=lambda x:x.size);result[kind]={'longestContinuousMatchUnits':m.size,'orderedMatchingFractionOfProse':round(sum(x.size for x in blocks)/max(1,len(a)),4),'warning':'重合是核查线索，不是风格评分；熟知原作和情节复写本身会增加重合。'}
 rows.append(result)
(base/'overlap.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2)+'\n')
print(json.dumps(rows,ensure_ascii=False,indent=2))
