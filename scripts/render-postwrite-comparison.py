"""Post-hoc semantic alignment; never an outline supplied to the writers."""
from pathlib import Path
import re,json,html,hashlib,os
ROOT=Path(__file__).resolve().parent.parent
BASE=ROOT/'artifacts/chat-chain-audit/natural-fiction-2026-10-24'
OUT=BASE/'postwrite'
labels=[('原作第一夜',BASE/'first-night-source.txt'),('标准初稿',BASE/'live/standard-style-writer-initial.md'),('标准：相同后处理',OUT/'live/ordinary-final.md'),('角色构思初稿',BASE/'live/style-composition-writer.md'),('角色：相同后处理',OUT/'live/roleplay-final.md')]
paragraphs=[]
for label,file in labels:
    text=re.sub(r'^(?:# )?第一夜\s*','',file.read_text())
    paragraphs.append([s.strip() for s in re.split(r'\n\s*\n',text.strip()) if s.strip()])
groups=[
('孤独、熟人、房屋异样与离城的人们',[(1,3),(1,9),(1,8),(1,11),(1,5)],'角色新稿把老人和房屋连到想象中的交情，再由粉红房子的陌生感转入屋内异样；迁徙观察继续承接为别人安排去处的念头，收回了原先几处独立的小结。标准初稿本来已有从找不到缺失之物到“那我呢”的推进，本轮主要保留。'),
('城外舒展与春日联想',[(4,5),(10,11),(9,10),(12,13),(6,7)],'两份修订稿都以行走及身体感受承接此前的郁闷。角色仍有“春天大概总让人……”的解释性收尾；标准仍直说“这不过是……念头”，未宣称所有解释都消失。'),
('夜归、哭声、迟疑与援手',[(6,11),(12,18),(11,17),(14,18),(8,11)],'角色新稿把犹豫、怕显得可疑与追赶的出现放在持续行动中展开；标准依然把心里尝试的称呼写成说出口，属于保留的事实转述错误。'),
('羞怯、本钱与恋爱自述',[(12,24),(19,32),(18,31),(19,31),(12,24)],'对白换人仍分段，不追求统一长段。角色新稿保留“坦白一点，对我倒有好处”，原作此处指对姑娘有利；行文更顺没有修掉这个指向错误。'),
('理想女子、贵妇幻想与关心缘由',[(25,33),(33,45),(32,44),(32,44),(25,36)],'角色的“您自己问的”仍将姑娘原本的自我反省转向对方；贵妇的孤独与胆怯也有从幻想家移置过去的问题。标准相应处保留“是我自己问的”，人物声音差距仍在。'),
('分手不舍与幻想家的生活',[(34,38),(46,52),(45,51),(45,50),(37,41)],'两条路径都保留热切、自我打断和可能冒昧的反应。角色把长期记忆与猜测姑娘哭泣原因连在同一段，但猜测究竟已经说出还是只在心里出现，仍不够明确。'),
('再见的条件、边界与信任',[(39,44),(53,61),(52,60),(51,60),(42,51)],'姑娘先找借口又收回、明确只做朋友并打断誓言，保有自己的目的；这些关键材料来自同一冻结事实，本轮没有新增演绎事件。'),
('秘密、告别与彻夜漫步',[(45,53),(62,70),(61,69),(61,69),(52,60)],'两稿都以等待明天、未揭晓的心事收束。角色结尾仍较多解释为何不愿回家；标准更简洁。本轮没有按篇幅不足添加内容。')]
alignment=[]
for title,ranges,note in groups:alignment.append({'title':title,'ranges':ranges,'reading':note})
for col,ps in enumerate(paragraphs):
    used=[i for _,ranges,_ in groups for i in range(ranges[col][0],ranges[col][1]+1)]
    assert used==list(range(1,len(ps)+1)),(col,len(ps),used)
(OUT/'alignment.json').write_text(json.dumps(alignment,ensure_ascii=False,indent=2)+'\n')
inventory=[{'label':label,'file':os.path.relpath(file,OUT),'paragraphs':len(ps),'sha256':hashlib.sha256(file.read_bytes()).hexdigest()}for (label,file),ps in zip(labels,paragraphs)]
(OUT/'inventory.json').write_text(json.dumps(inventory,ensure_ascii=False,indent=2)+'\n')
prefixes=['P','S','T','R','U']
rows=''
for number,(title,ranges,note) in enumerate(groups):
    rows+=f'<tr class="section" id="section-{number}"><th colspan="5">{html.escape(title)}</th></tr><tr>'
    for col,(start,end) in enumerate(ranges):
        rows+='<td>'+''.join(f'<p id="{prefixes[col]}{i:03}"><small>{prefixes[col]}{i:03}</small>{html.escape(paragraphs[col][i-1])}</p>'for i in range(start,end+1))+'</td>'
    rows+='</tr><tr class="note"><td colspan="5">'+html.escape(note)+'</td></tr>'
links=' · '.join('<a href="'+os.path.relpath(file,OUT)+'">'+label+'全文</a>'for label,file in labels)
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>白夜第一夜 · 相同写后处理对照</title><style>
*{box-sizing:border-box}body{margin:0;background:#faf8f3;color:#292622;font:17px/1.85 "Songti SC",serif}header{padding:22px 28px;border-bottom:1px solid #ddd3c7}h1{font-size:25px;margin:0 0 10px}header p{margin:7px 0;font:14px/1.8 system-ui;color:#625548}a{color:#255d76}nav{font:14px/1.7 system-ui;padding:10px 28px}main{overflow:auto;height:calc(100vh - 245px);min-height:500px}table{border-collapse:collapse;table-layout:fixed;width:100%;min-width:1400px}th{background:#eee9df;text-align:left;padding:13px 17px;font:600 15px/1.5 system-ui;border:1px solid #d9d1c6}thead th{position:sticky;top:0;z-index:1}td{width:20%;vertical-align:top;border:1px solid #ded8cd;padding:10px 20px}td p{margin:10px 0 25px;white-space:pre-wrap;overflow-wrap:anywhere}small{display:block;color:#958574;font:11px/1.5 system-ui}.section th{background:#f3efe7;color:#75634e}.note td{font:14px/1.8 system-ui;background:#f0ece3;padding:12px 20px}
</style><header><h1>《白夜》第一夜：相同写后处理下的标准写作与角色驱动</h1><p>6 Luna / max · 复用同一批真实初稿，各自固定一轮：独立审查 → 携完整旧稿修订 → 独立复审。标准没有独立构思调用；角色保留原有构思。没有重生成初稿，没有以篇幅不足触发扩写。</p><p>'''+links+'''</p><p>语义分组在成稿后完成，每段原样保留、按本稿顺序编号。允许一对多、多对多；不把五栏对应关系当作生成提纲。</p></header><nav>'''+''.join(f'<a href="#section-{i}">{i+1}. {html.escape(g[0])}</a>　'for i,g in enumerate(groups))+'''<br><a href="assessment.md">阅读结论、限制和失败记录</a> · <a href="live/result.json">实际调用记录</a> · <a href="blind/review.json">隐藏标签独立阅读</a> · <a href="../live/standard-style-writer-revision.md">上轮用户满意的标准返修稿（原样保留）</a></nav><main><table><thead><tr>'''+''.join('<th>'+html.escape(label)+'</th>'for label,_ in labels)+'</tr></thead><tbody>'+rows+'</tbody></table></main></html>'
(OUT/'comparison.html').write_text(page)
print([(x['label'],x['paragraphs'])for x in inventory])
