from pathlib import Path
import os
os.chdir(Path(__file__).resolve().parent.parent)
import json
old=Path('artifacts/chat-chain-audit/white-nights-first-night-2026-10-24');root=Path('artifacts/chat-chain-audit/natural-fiction-2026-10-24');fs=json.loads((old/'facts.json').read_text());notes=[]
changes={
1:[('，缺乏确认',''),('房子说话只是拟人幻想。','')],
3:[('；未写少女已经抱花离开','')],
4:[('，并未去意大利','')],
5:[('这是景物的抒情类比，不是又遇见一个真实姑娘，也不是预知今晚姑娘的命运。','这是春日景物引起的联想。')],
9:[('没有挥杖打人或肢体搏斗。','')],
24:[('自述身世笨拙，','')],
26:[('此举只是幻想，并未真向贵妇实行。','')],
38:[('并不确知她哭的缘由。','')],
48:[('不能断言此后人生已经改变。','')]
}
for i,replacements in changes.items():
 for a,b in replacements:
  assert a in fs[i-1]['description'],(i,a)
  fs[i-1]['description']=fs[i-1]['description'].replace(a,b)
for i,note in [(1,'房屋说话是人物拟人幻想；老人是否关注他未得到外部证实。'),(3,'少女仅招呼卖花小贩，未确定购买或抱花离开。'),(4,'意大利是当下景物的比喻，没有实际赴意事件；原文未说明过去是否去过意大利。'),(5,'病弱少女为春景联想，不另设人物相遇，也不据此预告今晚姑娘的命运。'),(9,'不增添挥杖打人或搏斗。'),(26,'贵妇场景属于幻想，不增添实际攀谈。'),(38,'姑娘哭的原因本夜未揭露。'),(48,'和解是叙述者当下的猜想，不确认终身改变。')]:notes.append({'recipient':'character:a','sourceEventIds':[f'f{i:02d}'],'note':note})
fs[38]['description']+='她先借可能再次遇见骚扰说明见他的理由，随即收回，承认只是想见他说话；她欲言又止，保留自己的秘密。'
fs[46]['description']+='她拿幻想家爱幻想的性情逗他，说留着秘密或许更对他的口味，有点像他想象的恋情故事。'
(root/'facts.json').write_text(json.dumps(fs,ensure_ascii=False,indent=2)+'\n');(root/'verification-notes.json').write_text(json.dumps(notes,ensure_ascii=False,indent=2)+'\n')
(root/'input-changes.json').write_text(json.dumps({'baseline':str(old/'facts.json'),'changes':'将核验注释分离；恢复P039/P047姑娘的借口、自我打断和逗趣；移除宿主添加的身世概括；主要事件、先后、人物与知情范围不变。','attribution':'属于输入交接和共享流程共同修复，不能将新旧差异全归因于某条提示或单一skill。'},ensure_ascii=False,indent=2)+'\n')
