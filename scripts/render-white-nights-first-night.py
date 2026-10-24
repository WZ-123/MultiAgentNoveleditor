"""Render whole manuscripts, preserving every paragraph; alignment is post hoc."""
from pathlib import Path
import json,html,re,hashlib
ROOT=Path(__file__).resolve().parent.parent
OUT=ROOT/'artifacts/chat-chain-audit/white-nights-first-night-2026-10-24'
LIVE=OUT/'live-corrected'
labels=[('原文（荣如德译本）',OUT/'first-night-source.txt'),('无文风 · 单 writer',LIVE/'no-style-writer.md'),('提取文风 · 单 writer',LIVE/'style-writer.md'),('提取文风 · 构思＋writer',LIVE/'style-composition-writer.md')]
ps=[]
for label,p in labels:
 text=p.read_text(); text=re.sub(r'^(?:# )?第一夜\s*','',text)
 ps.append([x.strip() for x in re.split(r'\n\s*\n',text.strip()) if x.strip()])
# Alignment contains inclusive 1-based paragraph ranges. It must cover every
# paragraph once, in order. Missing correspondences remain visibly empty.
alignpath=OUT/'alignment.json'
align=json.loads(alignpath.read_text()) if alignpath.exists() else [{'title':'完整正文（尚未完成段落对齐）','ranges':[[1,len(p)]for p in ps]}]
for col,paragraphs in enumerate(ps):
 used=[]
 for row in align:
  span=row['ranges'][col]
  if span: used+=list(range(span[0],span[1]+1))
 assert used==list(range(1,len(paragraphs)+1)),(col,len(paragraphs),used)
heads=''.join('<th>'+html.escape(t)+'</th>'for t,p in labels)
rows=''
for section_index,r in enumerate(align):
 rows+='<tr id="section-'+str(section_index)+'" class="section"><th colspan="4">'+html.escape(r['title'])+'</th></tr><tr>'
 for col,span in enumerate(r['ranges']):
  rows+='<td>'
  if span:
   for index in range(span[0]-1,span[1]):
    rows+='<p><small>'+('P' if col==0 else chr(64+col))+'%03d'%(index+1)+'</small>'+html.escape(ps[col][index])+'</p>'
  else:rows+='<p class="missing">没有独立对应段落</p>'
  rows+='</td>'
 rows+='</tr>'
 if r.get('reading'):rows+='<tr class="note"><td colspan="4">'+html.escape(r['reading'])+'</td></tr>'
links=' · '.join('<a href="'+str(p.relative_to(OUT))+'">'+html.escape(t)+'全文</a>'for t,p in labels)
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>《白夜》第一夜 · 同事件四栏对照</title><style>
*{box-sizing:border-box}html,body{height:100%}body{display:flex;flex-direction:column;margin:0;background:#faf8f3;color:#292622;font:17px/1.85 "Songti SC","Noto Serif CJK SC",serif}header{flex:none;padding:24px 30px;border-bottom:1px solid #ddd3c7}h1{font-size:25px;margin:0 0 10px}header p{margin:5px 0;color:#665b50;font:14px/1.8 system-ui}a{color:#255d76}main{overflow:auto;flex:1;min-height:0}table{border-collapse:collapse;table-layout:fixed;width:100%;min-width:1440px}th{background:#eee9df;text-align:left;padding:14px 20px;font:600 16px/1.5 system-ui;border:1px solid #d9d1c6}thead th{position:sticky;top:0;z-index:1}td{width:25%;vertical-align:top;border:1px solid #ded8cd;padding:10px 22px}p{margin:12px 0 24px;white-space:pre-wrap;overflow-wrap:anywhere}small{display:block;color:#9b8b78;font:11px/1.5 system-ui;margin:0 0 4px}.section th{background:#f3efe7;font-size:14px;color:#75634e}.missing{color:#937c67}.note td{font:14px/1.8 system-ui;color:#625548;background:#f5f0e8;padding:14px 22px}footer{flex:none;padding:10px 30px;font:14px/1.8 system-ui}
</style><header><h1>《白夜》第一夜：幻想家的自述与初次相见</h1><p>同一份53段来源事实与知情边界 · gpt-6-luna / max · 第一夜不参与文风提取 · 每种写法一次，保留失败</p><p>'''+links+''' · <a href="assessment.md">阅读评估与限制</a> · <a href="live-corrected/result.json">实际调用记录</a></p><p>段落编号为原文／各稿自身顺序。对齐在写作完成后进行，允许合段与拆段，未要求writer照着原文段落填空。</p></header><main><table><thead><tr>'''+heads+'</tr></thead><tbody>'+rows+'</tbody></table></main><footer>全文均保留；这是一组冻结原作事件的写作组件对照，未冒充自主角色重演或用户批准保存整链。原译文使用现有工作区来源文件，出处及清理见 source-manifest.json。</footer></html>'
(OUT/'comparison.html').write_text(page)
(OUT/'paragraph-inventory.json').write_text(json.dumps([{'label':label,'file':str(p.relative_to(OUT)),'paragraphs':len(pars),'han':len(re.findall(r'[\u4e00-\u9fff]',p.read_text())),'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}for (label,p),pars in zip(labels,ps)],ensure_ascii=False,indent=2)+'\n')
print([(l,len(p))for(l,_),p in zip(labels,ps)])
