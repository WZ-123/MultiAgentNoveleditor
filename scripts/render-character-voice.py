"""Render preserved prose without editing it; paragraph IDs are evidence links."""
from pathlib import Path
import html,json
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'artifacts/chat-chain-audit/character-voice-2026-10-25'
columns=[('O','原文：荣如德署名中文来源',ROOT/'artifacts/chat-chain-audit/natural-fiction-2026-10-24/first-night-source.txt'),('H','历史标准稿',OUT/'standard/historical-standard.md'),('I','本次标准初稿',OUT/'standard/initial.md'),('F','本次最终候选',OUT/'standard/final.md')]
sections=[];counts={}
for prefix,label,file in columns:
 paragraphs=file.read_text().split('\n\n');counts[prefix]=len(paragraphs)
 sections.append('<section><h2>'+html.escape(label)+'</h2>'+''.join(f'<p id="{prefix}{i:03}"><a class="pid" href="#{prefix}{i:03}">{prefix}{i:03}</a>'+html.escape(p).replace('\n','<br>')+'</p>' for i,p in enumerate(paragraphs,1))+'</section>')
style='''body{margin:0;background:#f5f3ed;color:#242321;font:17px/1.9 Georgia,"Songti SC",serif}header{padding:20px 28px;border-bottom:1px solid #c8c1b4}h1{font-size:25px;margin:0}nav{display:flex;gap:20px;flex-wrap:wrap;font:15px/2 system-ui}a{color:#516346}main{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:0}section{padding:20px;border-right:1px solid #ccc;min-width:0}h2{font:600 18px/1.5 system-ui}p{white-space:normal;overflow-wrap:anywhere;margin:0 0 22px;scroll-margin-top:20px}.pid{display:block;font:11px/1.5 system-ui;color:#7a7569;text-decoration:none}@media(max-width:1000px){main{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:600px){main{grid-template-columns:1fr}}'''
page='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>人物声音全文对照</title><style>'+style+'</style><header><h1>人物声音全文对照</h1><nav><a href="assessment.md">本次审计</a><a href="#I029">初遇</a><a href="#F038">失言与改口</a><a href="#F081">临别条件</a><a href="standard/initial.md">初稿全文</a><a href="standard/final.md">最终全文</a></nav></header><main>'+''.join(sections)+'</main></html>'
(OUT/'comparison.html').write_text(page)
(OUT/'reading-manifest.json').write_text(json.dumps({'columns':[{ 'prefix':p,'label':label,'file':str(file.relative_to(ROOT))} for p,label,file in columns],'paragraphs':counts,'proseTransformed':False},ensure_ascii=False,indent=2))
