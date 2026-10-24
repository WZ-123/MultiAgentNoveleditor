# coding: utf-8
"""Read-only rendering of actual runtime evidence; never generates fiction."""
from pathlib import Path
import json,re,html,os,hashlib,sys
ROOT=Path(__file__).resolve().parent.parent
OUT=Path(os.environ.get('MANA_ACTUAL_EVIDENCE_ROOT',str(ROOT/'artifacts/chat-chain-audit/white-nights-auto-actual-2026-10-24')))
PREV=ROOT/'artifacts/chat-chain-audit/three-writing-modes-2026-10-24'
LATEST=OUT/sys.argv[1]
receipt=json.loads((LATEST/'result.json').read_text())
session=json.loads((LATEST/('session.json' if (LATEST/'session.json').exists() else 'checkpoint.json')).read_text())
style='''*{box-sizing:border-box}body{margin:0;background:#faf8f3;color:#292622;font:17px/1.85 "Songti SC",serif}header{padding:18px 24px}h1{font:600 24px/1.5 system-ui;margin:0 0 8px}header p,nav{font:14px/1.7 system-ui;margin:7px 0}a{color:#225f7b}main{height:calc(100vh - 230px);min-height:450px;overflow:auto}table{border-collapse:collapse;table-layout:fixed;width:100%;min-width:1250px}th,td{border:1px solid #d8d0c4;padding:12px 17px;vertical-align:top}th{font:600 15px/1.5 system-ui;background:#eee8de;text-align:left}thead th{position:sticky;top:0;z-index:1}td{width:20%}p{margin:8px 0 24px;white-space:pre-wrap;overflow-wrap:anywhere}small{display:block;font:11px/1.5 system-ui;color:#8b7763}.note td{font:14px/1.8 system-ui;background:#f0ebe2}.section th{background:#f4f0e8}article{max-width:1100px;margin:30px auto;padding:0 25px}details{margin:20px 0}summary{font:600 16px/1.7 system-ui;cursor:pointer}pre{white-space:pre-wrap;font:14px/1.8 system-ui}blockquote{border-left:3px solid #cdbfa9;margin:15px 0;padding:8px 18px}'''
def ps(text):
 return [p.strip() for p in re.split(r'\n\s*\n',text) if p.strip() and not re.fullmatch(r'(?:#+\s*)?(?:白夜[·・：:]?\s*)?第一夜',p.strip())]
def page(title,body):return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>'+title+'</title><style>'+style+'</style>'+body+'</html>'
def link(file,label):return '<a href="'+os.path.relpath(file,OUT)+'">'+html.escape(label)+'</a>'
# Preserve every actual writer response and each intermediate dialogue draft.
archives=[]
archive_roots=list(dict.fromkeys([ROOT/'artifacts/chat-chain-audit/white-nights-auto-actual-2026-10-24',OUT]))
for d in sorted(p for base in archive_roots for p in base.iterdir() if p.is_dir() and (p/'result.json').exists() and (p.name.startswith('attempt-') or p.name.startswith('batch-'))):
 r=json.loads((d/'result.json').read_text());calls={c['number']:c for c in r.get('calls',[])}
 for raw in sorted(set(d.glob('call-*-output.json'))|set(d.glob('call-*-identity-turn-*.json'))):
  m=re.match(r'call-(\d+)',raw.name);c=calls.get(int(m[1])) if m else None
  if not c or c.get('purpose') not in ['automatic_standard_part','roleplay_author','writing_revision']:continue
  data=json.loads(raw.read_text())
  try:v=json.loads(data['text'])
  except (KeyError,json.JSONDecodeError):continue
  content=v.get('appendText') or v.get('content') or next((x.get('content') for x in v.get('changes',[]) if x.get('resourceRef')=='chapter:chapter-002.md'),None)
  if content:
   file=d/(raw.stem+'-prose.md');file.write_text(content);archives.append((d.parent.name+' / '+d.name+' / '+c['purpose']+' / '+raw.stem,file))
 for f in sorted(d.glob('*.md')):
  if f.name in ['final.md','initial.md','assembled-initial.md','postwrite-current.md'] or f.name.startswith('revision-'):archives.append((d.parent.name+' / '+d.name+' / '+f.stem,f))
body='<article><h1>真实自动流程：全部正文、片段与失败记录</h1><p>这里只展示模型实际产生的文本；未完成的场景不会用原作或历史稿补齐。'+link(OUT/'comparison.html','逐段对照')+' · '+link(OUT/'assessment.md','分析与验证边界')+' · '+link(OUT/'actual-recorder.html','实际角色响应与事件账本')+'</p>'
inventory=[]
for i,(label,f) in enumerate(archives):
 t=f.read_text();inventory.append({'label':label,'file':os.path.relpath(f,OUT),'sha256':hashlib.sha256(f.read_bytes()).hexdigest(),'paragraphs':len(ps(t))})
 body+='<details id="draft-'+str(i)+'"><summary>'+html.escape(label)+'</summary>'+link(f,'原文件')+''.join('<p><small>'+str(n+1)+'</small>'+html.escape(p)+'</p>' for n,p in enumerate(ps(t)))+'</details>'
body+='<h2>各次调用与失败原始记录</h2>'
for d in sorted(p for base in archive_roots for p in base.glob('*/result.json')):
 if d.parent.name.startswith(('attempt-','batch-')):body+='<p>'+link(d,d.parent.name+' / result.json')+'</p>'
(OUT/'drafts.html').write_text(page('真实自动写作：全文与失败存档',body+'</article>'))
# Actual actor transcript, not a replacement manuscript.
body='<article><h1>真实小剧场响应与事件账本</h1><p>这是演绎证据，不是小说正文。人物私下意图仅供作者审阅，不表示其他人物已知。按实际轮次保存；源于原作梗概的目标与角色真实步骤分开。</p>'
for theatre in session.get('theatres',[]):
 c=theatre['session'];body+='<h2>'+html.escape(theatre['id'])+'</h2>'
 for r in c.get('rounds',[]):
  body+='<details><summary>第'+str(r['number'])+'轮</summary>'
  for direction in r.get('directions',[]):body+='<pre>导演指导（不是已发生事实）\n'+html.escape(json.dumps(direction,ensure_ascii=False,indent=2))+'</pre>'
  for ref,proposal in r.get('proposals',{}).items():body+='<pre>实际角色响应 '+html.escape(ref)+'\n'+html.escape(json.dumps(proposal,ensure_ascii=False,indent=2))+'</pre>'
  for event in c.get('events',[]):
   if event['round']==r['number']:body+='<blockquote>'+html.escape(event['origin']+' / '+event['id']+'\n'+event['description'])+'</blockquote>'
  for review in r.get('resolutionReviews',[]):body+='<pre>裁定审查\n'+html.escape(json.dumps(review,ensure_ascii=False,indent=2))+'</pre>'
  body+='</details>'
body+='</article>';(OUT/'actual-recorder.html').write_text(page('实际角色演绎证据',body))
(OUT/'draft-inventory.json').write_text(json.dumps(inventory,ensure_ascii=False,indent=2)+'\n')
if not (LATEST/'final.md').exists():
 prefix=next((p['content'] for p in session.get('passageParts',[]) if p.get('kind')=='standard'),None)
 body='<article><h1>真实自动流程尚未产出完整章节</h1><p>当前状态：'+html.escape(session.get('status',''))+' / '+html.escape(session.get('phase',''))+'。未用原作冻结记录或历史稿补写小剧场，没有把独白初稿当作后处理完成稿。</p><p>'+link(OUT/'actual-recorder.html','实际角色响应与事件账本')+' · '+link(OUT/'drafts.html','全部已生成正文与失败')+' · '+link(OUT/'assessment.md','过程与限制')+' · '+link(PREV/'comparison.html','上轮完整三稿对照')+'</p>'
 body+='<p>实际停点：'+html.escape(str(receipt.get('error') or '尚无完整章稿'))+'</p>'
 if prefix:body+='<h2>本轮已产生的标准独白初稿（尚未全文后处理）</h2>'+''.join('<p><small>'+str(n+1)+'</small>'+html.escape(p)+'</p>' for n,p in enumerate(ps(prefix)))
 (OUT/'comparison.html').write_text(page('真实自动流程检查点',body+'</article>'))
 print('Archived actual outputs; final manuscript not available, no fabricated full comparison.');sys.exit(0)
labels=[('原作第一夜',ROOT/'artifacts/chat-chain-audit/natural-fiction-2026-10-24/first-night-source.txt'),('上轮标准写作',PREV/'live/ordinary-final.md'),('上轮全局：冻结回放',PREV/'live/roleplay-final.md'),('上轮自动：冻结回放',PREV/'live-auto-append-verified/auto_roleplay-final.md'),('本轮自动：真实演绎',LATEST/'final.md')]
paragraphs=[ps(f.read_text()) for _,f in labels];align=json.loads((OUT/'alignment.json').read_text());prefix=['P','S','G','A','T']
for col,items in enumerate(paragraphs):
 used=[n for g in align for n in range(g['ranges'][col][0],g['ranges'][col][1]+1)];assert used==list(range(1,len(items)+1)),(col,len(items))
rows=''
for i,g in enumerate(align):
 rows+='<tr class="section" id="section-'+str(i)+'"><th colspan="5">'+html.escape(g['title'])+'</th></tr><tr>'
 for col,(start,end) in enumerate(g['ranges']):rows+='<td>'+''.join('<p id="'+prefix[col]+str(n).zfill(3)+'"><small>'+prefix[col]+str(n).zfill(3)+'</small>'+html.escape(paragraphs[col][n-1])+'</p>' for n in range(start,end+1))+'</td>'
 rows+='</tr><tr class="note"><td colspan="5">'+html.escape(g.get('reading',''))+'</td></tr>'
head='<header><h1>《白夜》第一夜：真实自动角色驱动与上轮三稿</h1><p>同一梗概、同版文风、6 Luna/max。独白由标准writer写，初见交谈由独立角色实际演绎，完整章节才统一后处理。实际检查点续跑与失败均保留，不冒充一次无中断。</p><p>'+' · '.join(link(f,label+'全文') for label,f in labels)+'</p><nav>'+''.join('<a href="#section-'+str(i)+'">'+str(i+1)+'. '+html.escape(g['title'])+'</a>　' for i,g in enumerate(align))+'</nav><p>'+link(OUT/'postwrite-comparison.html','本轮后处理前后全文')+' · '+link(OUT/'drafts.html','全部新旧正文与失败')+' · '+link(OUT/'assessment.md','阅读分析与边界')+' · '+link(OUT/'actual-recorder-readable.html','逐轮可读角色记录')+'</p><p>语义对齐在成稿后建立，每段保持本稿顺序；自然段不是一一对应。实际演绎可能产生与梗概不同的细节，分析中另列事实差异。</p></header>'
(OUT/'comparison.html').write_text(page('白夜真实自动流程逐段对照',head+'<main><table><thead><tr>'+''.join('<th>'+label+'</th>' for label,_ in labels)+'</tr></thead><tbody>'+rows+'</tbody></table></main>'))
(OUT/'comparison-inventory.json').write_text(json.dumps([{'label':label,'file':os.path.relpath(f,OUT),'paragraphs':len(items),'sha256':hashlib.sha256(f.read_bytes()).hexdigest()} for (label,f),items in zip(labels,paragraphs)],ensure_ascii=False,indent=2)+'\n')
print('Comparison paragraphs:',[len(p) for p in paragraphs])
