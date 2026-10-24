# coding: utf-8
"""Preserve all prose. Semantic ranges are assigned after reading, never fed to writers."""
from pathlib import Path
import re,json,html,hashlib,os
ROOT=Path(__file__).resolve().parent.parent
OUT=ROOT/'artifacts/chat-chain-audit/three-writing-modes-2026-10-24'
BASE=ROOT/'artifacts/chat-chain-audit/natural-fiction-2026-10-24'
AUTO=OUT/'live-auto-append-verified'
# Only use a completed current protocol result for the primary comparison.
assert json.loads((AUTO/'result.json').read_text())['passed']
labels=[('原作第一夜',BASE/'first-night-source.txt'),('标准写作',OUT/'live/ordinary-final.md'),('全局角色驱动',OUT/'live/roleplay-final.md'),('自动角色驱动',AUTO/'auto_roleplay-final.md')]
def paragraphs(text):
    ps=[p.strip() for p in re.split(r'\n\s*\n',text.strip()) if p.strip()]
    return [p for p in ps if not re.fullmatch(r'(?:#+\s*)?(?:白夜[·・：:]?\s*)?第一夜',p)]
ps=[paragraphs(f.read_text()) for _,f in labels]
align=json.loads((OUT/'alignment.json').read_text())
for col,items in enumerate(ps):
    used=[n for g in align for n in range(g['ranges'][col][0],g['ranges'][col][1]+1)]
    assert used==list(range(1,len(items)+1)),(col,len(items),used)
prefix=['P','S','G','A']
rows=''
for i,g in enumerate(align):
    rows+=f'<tr class="section" id="section-{i}"><th colspan="4">{html.escape(g["title"])}</th></tr><tr>'
    for col,(start,end) in enumerate(g['ranges']):
        rows+='<td>'+''.join(f'<p id="{prefix[col]}{n:03}"><small>{prefix[col]}{n:03}</small>{html.escape(ps[col][n-1])}</p>' for n in range(start,end+1))+'</td>'
    rows+='</tr><tr class="note"><td colspan="4">'+html.escape(g.get('reading',''))+'</td></tr>'
style='''*{box-sizing:border-box}body{margin:0;background:#faf8f3;color:#292622;font:18px/1.85 "Songti SC",serif}header{padding:18px 24px}h1{font:600 24px/1.5 system-ui;margin:0 0 8px}header p,nav{font:14px/1.7 system-ui;margin:7px 0}a{color:#225f7b}main{height:calc(100vh - 215px);min-height:450px;overflow:auto}table{border-collapse:collapse;table-layout:fixed;width:100%;min-width:1250px}th,td{border:1px solid #d8d0c4;padding:12px 18px;vertical-align:top}th{font:600 15px/1.5 system-ui;background:#eee8de;text-align:left}thead th{position:sticky;top:0;z-index:1}td{width:25%}p{margin:8px 0 24px;white-space:pre-wrap;overflow-wrap:anywhere}small{display:block;font:11px/1.5 system-ui;color:#8b7763}.note td{font:14px/1.8 system-ui;background:#f0ebe2}.section th{background:#f4f0e8}article{max-width:850px;margin:30px auto;padding:0 25px}details{margin:20px 0}summary{font:600 16px/1.7 system-ui;cursor:pointer}'''
links=' · '.join(f'<a href="{os.path.relpath(f,OUT)}">{label}全文</a>' for label,f in labels)
page='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>白夜第一夜 · 三模式全文对照</title><style>'+style+'</style><header><h1>《白夜》第一夜：三种模式，相同全文后处理</h1><p>6 Luna / max · 同一梗概、事实与知情记录、同版荣如德署名中文样本文风 · 每稿完成一次全文审查、完整旧稿修订及复审</p><p>'+links+'</p><nav>'+''.join(f'<a href="#section-{i}">{i+1}. {html.escape(g["title"])}</a>　' for i,g in enumerate(align))+'</nav><p><a href="drafts.html">全部新旧正文与失败稿</a> · <a href="assessment.md">阅读分析与验证边界</a> · <a href="inventory.json">全文与段落核对</a></p><p>段号为各稿自身顺序；语义对齐在成稿后完成，允许一对多。角色部分为冻结原作记录回放写作，不冒充自主角色重演。</p></header><main><table><thead><tr>'+''.join('<th>'+label+'</th>' for label,_ in labels)+'</tr></thead><tbody>'+rows+'</tbody></table></main></html>'
(OUT/'comparison.html').write_text(page)
# Extract every model-authored prose response, even when rejected or superseded.
archives=[]
for directory in ['live','live-auto-retry','live-auto-append','live-auto-append-verified']:
    d=OUT/directory
    receipt=json.loads((d/'result.json').read_text())
    for call in receipt.get('calls',[]):
        f=d/('call-'+str(call['number'])+'-output.json')
        if not f.exists():continue
        value=json.loads(json.loads(f.read_text())['text'])
        body=value.get('appendText') or value.get('content') or next((c.get('content') for c in value.get('changes',[]) if c.get('resourceRef')=='chapter:chapter-002.md'),None)
        if body:
            target=d/('prose-call-'+str(call['number'])+'.md');target.write_text(body);archives.append((directory+' / '+call['case']+' / '+str(call['number'])+' '+call['purpose'],target))
    for f in sorted(d.glob('*assembled-initial.md')):archives.append((directory+' / 未后处理合稿',f))
    for f in sorted(d.glob('*final.md')):archives.append((directory+' / 后处理全文',f))
for label,f in [('上轮用户满意标准稿（保留）',BASE/'live/standard-style-writer-revision.md'),('上轮标准后处理',BASE/'postwrite/live/ordinary-final.md'),('上轮角色后处理',BASE/'postwrite/live/roleplay-final.md')]:archives.append((label,f))
inventory=[]
archivepage='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>白夜全部正文存档</title><style>'+style+'</style><article><h1>全部新旧正文与失败稿</h1><p>每份文本保持原样。单独片段、合稿和后处理稿分别展示；重复的失败合稿也完整保留。</p><p><a href="comparison.html">返回原作与三种模式逐段对照</a></p>'
for i,(label,f) in enumerate(archives):
    body=f.read_text();inventory.append({'label':label,'file':os.path.relpath(f,OUT),'sha256':hashlib.sha256(f.read_bytes()).hexdigest(),'paragraphs':len(paragraphs(body)),'characters':len(body)})
    archivepage+=f'<details id="draft-{i}"><summary>{html.escape(label)}</summary><a href="{os.path.relpath(f,OUT)}">打开原文件</a>'+''.join(f'<p><small>{n+1:03}</small>{html.escape(p)}</p>' for n,p in enumerate(paragraphs(body)))+'</details>'
(OUT/'drafts.html').write_text(archivepage+'</article></html>')
(OUT/'inventory.json').write_text(json.dumps({'comparison':[{'label':label,'file':os.path.relpath(f,OUT),'paragraphs':len(items),'sha256':hashlib.sha256(f.read_bytes()).hexdigest()} for (label,f),items in zip(labels,ps)],'archives':inventory},ensure_ascii=False,indent=2)+'\n')
print([len(items) for items in ps],len(archives),'archived prose files')
