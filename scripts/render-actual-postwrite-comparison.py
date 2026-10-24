# coding: utf-8
from pathlib import Path
import re,html,json
ROOT=Path(__file__).resolve().parent.parent
OUT=ROOT/'artifacts/chat-chain-audit/white-nights-auto-actual-2026-10-25'
D=OUT/'batch-6'
def ps(f):return [p.strip() for p in re.split(r'\n\s*\n',f.read_text()) if p.strip() and not re.fullmatch(r'(?:#+\s*)?(?:白夜[·・：:]?\s*)?第一夜',p.strip())]
a,b=ps(D/'assembled-initial.md'),ps(D/'final.md');assert len(a)==len(b)==50
esc=html.escape
style='body{margin:25px;background:#faf8f3;color:#292622;font:18px/1.9 "Songti SC",serif}header{max-width:1200px;margin:auto}h1{font:600 25px/1.5 system-ui}header p{font:15px/1.8 system-ui}a{color:#225f7b}table{table-layout:fixed;border-collapse:collapse;width:100%}th,td{border:1px solid #d8d0c4;width:50%;padding:18px 24px;vertical-align:top}th{background:#eee8de;font:600 16px system-ui}p{white-space:pre-wrap;overflow-wrap:anywhere;margin:0}small{display:block;color:#88775e;font:12px/1.8 system-ui}tr:target{background:#f3ebd9}@media(max-width:800px){body{margin:10px}td{padding:12px;font-size:16px}}'
body='<header><h1>本轮全文后处理前后逐段对照</h1><p>左：标准独白＋真实角色片段＋章末叙述组成的全文。右：同一全文的一轮统一修订后稿。正文均为实际6 Luna/max输出，未人工润色。两稿恰有相同段数，按叙事对应排列；段数相同不代表修订较好。</p><p>重点看<a href="#p14">第14段起的直接对白</a>、<a href="#p28">第28段核验口吻</a>、<a href="#p38">第38段起的条件交谈</a>。 <a href="comparison.html">与上轮三稿及原作对照</a> · <a href="batch-6/assembled-initial.md">处理前全文</a> · <a href="batch-6/final.md">处理后全文</a> · <a href="assessment.md">阅读结论与失败</a></p></header><table><thead><tr><th>统一后处理前</th><th>统一后处理后</th></tr></thead><tbody>'
for i,(x,y) in enumerate(zip(a,b),1):body+='<tr id="p'+str(i)+'"><td><small>I'+str(i).zfill(3)+'</small><p>'+esc(x)+'</p></td><td><small>T'+str(i).zfill(3)+'</small><p>'+esc(y)+'</p></td></tr>'
(OUT/'postwrite-comparison.html').write_text('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>白夜：本轮后处理前后全文</title><style>'+style+'</style>'+body+'</tbody></table></html>')
print('Preserved',len(a)+len(b),'paragraphs')
