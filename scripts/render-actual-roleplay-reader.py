"""Readable view of saved decisions and outcomes; does not access hidden reasoning."""
from pathlib import Path
import json,html,os
ROOT=Path(__file__).resolve().parent.parent
OUT=Path(os.environ.get('MANA_ACTUAL_EVIDENCE_ROOT',str(ROOT/'artifacts/chat-chain-audit/white-nights-auto-actual-2026-10-24')))
LATEST=OUT/os.environ.get('MANA_ACTUAL_LATEST_BATCH','batch-2')
s=json.loads((LATEST/('session.json' if (LATEST/'session.json').exists() else 'checkpoint.json')).read_text())['theatres'][0]['session']
def esc(v):return html.escape(str(v))
def para(v,cls=''):return '<p'+(' class="'+cls+'"' if cls else '')+'>'+esc(v)+'</p>' if v else ''
def named(ref):return {'character:a':'幻想家','character:b':'陌生姑娘','人物1':'幻想家','人物2':'陌生姑娘'}.get(ref,ref or '未指定')
def link(file,label):return '<a href="'+esc(file)+'">'+esc(label)+'</a>'
packets={}
def ancestors(d):
 r=json.loads((d/'result.json').read_text());return (ancestors(Path(r['experiment']['resumedFrom'])) if r['experiment'].get('resumedFrom') else [])+[d]
for d in ancestors(LATEST):
 r=json.loads((d/'result.json').read_text())
 for call in r['calls']:
  if call['purpose']!='roleplay_actor':continue
  p=d/('call-'+str(call['number'])+'-input.json');x=json.loads(json.loads(p.read_text())['text'])
  packets[(x['currentSituation']['round'],x['self']['handle'])]=(x,os.path.relpath(p,OUT))
style='''*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:#f6f3ed;color:#292b2b;font:18px/1.85 "Songti SC",serif}aside{position:fixed;inset:0 auto 0 0;width:215px;padding:25px 20px;overflow:auto;background:#eee9df;font:14px/1.8 system-ui}aside a{display:block;margin:8px 0}a{color:#2b6271;text-decoration-thickness:1px;text-underline-offset:3px}main{max-width:1190px;margin:0 auto 0 235px;padding:36px 35px}h1{font:600 30px/1.45 system-ui;margin:0 0 15px}h2{font:600 23px/1.5 system-ui;margin:0}h3{font:600 16px/1.5 system-ui;color:#5b6869;margin:0 0 12px}p{margin:0 0 13px;overflow-wrap:anywhere}.intro{font:16px/1.85 system-ui;color:#586061}.round{background:#fffdf8;border:1px solid #ded8cd;border-radius:12px;padding:26px;margin:25px 0;scroll-margin-top:18px}.round.failed{border:2px solid #a75c43}.status{font:14px/1.7 system-ui;color:#677663;margin:7px 0 22px}.failed .status{color:#a14e35}.columns{display:grid;grid-template-columns:1fr 1fr;gap:24px}.panel{padding:19px;background:#f4f1ea;border-radius:8px;margin:14px 0}.response{padding:18px 22px;border-left:3px solid #6b8b8c;background:#f1f6f4;margin:15px 0}.dialogue{font-size:22px}.caption,summary{font:14px/1.8 system-ui;color:#647071}.event{padding:9px 0;border-top:1px solid #ebe6dd}.sources{font:13px/1.8 system-ui}.sources a{margin-right:15px}details{margin:15px 0}summary{cursor:pointer}ul{padding-left:22px}.banner{padding:17px;background:#f0e4d8;border-left:3px solid #a46944;margin:20px 0;font:16px/1.8 system-ui}@media(max-width:900px){aside{position:static;width:auto;max-height:150px}aside a{display:inline-block;margin:5px 12px 5px 0}main{margin:0;padding:22px}.columns{grid-template-columns:1fr}}'''
body='<aside><b>本轮真实小剧场</b>'+link('#overview','运行概览')+''.join(link('#r'+str(r['number']),'第'+str(r['number'])+'轮 · '+('已通过' if r.get('resolved') else '暂停')) for r in s['rounds'])+link('actual-recorder.html','原始账本')+'</aside><main><header id="overview"><h1>《白夜》：这些角色如何作出回应</h1>'
body+=para('这是对已保存输入、任务目标、角色回应、裁定和审查的可读整理，不包含内部思维链，也不补写未记录的推理。导演的动机说明是给角色的指令；角色情绪是模型显式输出的状态，均不等于心理过程实录。','intro')
body+=para('同一梗概 · 6 Luna/max · 两个隔离角色 · '+str(s['round'])+'轮已通过','intro')
body+='<div class="banner">'+esc('本页来自真实检查点。第22轮原角色局部修正的前后提案均保留；后续状态：'+s['status']+'。章稿与后处理结果见本轮分析，不将待核验提案作为已发生事实。')+'</div>'
body+='<p class="sources">'+link('assessment.md','完整分析与失败')+link('drafts.html','已生成文稿')+link(os.path.relpath(LATEST/'session.json',OUT),'原始会话JSON')+'</p></header>'
for r in s['rounds']:
 n=r['number'];resolved=bool(r.get('resolved'));body+='<article class="round'+('' if resolved else ' failed')+'" id="r'+str(n)+'"><h2>第'+str(n)+'轮 · '+esc('、'.join(named(ref) for ref in r.get('active',[])))+'</h2>'+para('已通过并写入事件账本' if resolved else '提案保留，核验退回，尚未写入通过事件','status')
 for ref,p in r.get('proposals',{}).items():
  handle={'character:a':'人物1','character:b':'人物2'}[ref];packet,src=packets[(n,handle)];direction=packet.get('performanceDirection',{})
  body+='<div class="columns"><section><h3>角色此时收到的信息</h3>'
  perceptions=packet.get('perceptions',[]);new=packet['currentSituation'].get('newPerceptionIds',[])
  fresh=[q for q in perceptions if q['id'] in new]
  body+=''.join(para(q['description']) for q in fresh) if fresh else para('没有新增的感知条目；仍依据已有见闻回应。')
  body+='<details><summary>展开本次输入中的全部既有见闻与自身资料</summary>'
  body+=''.join(para(v['text']) for v in packet['self'].get('facts',[]))+''.join(para(v['text']) for v in packet.get('subjectiveBaseline',[]))+''.join(para('第'+str(q['round'])+'轮：'+q['description']) for q in perceptions)+'</details></section>'
  body+='<section><h3>导演希望怎样推进</h3>'+para(direction.get('objective'))
  body+='<details><summary>导演给出的动机与停步条件</summary>'+para(direction.get('motivation'))+para(direction.get('stopCondition'))+'</details></section></div>'
  body+='<section class="response"><h3>'+esc(named(ref))+'的实际回应</h3>'+para('显式情绪：'+p.get('emotion','未记录'),'caption')
  for step in p.get('steps',[]):
   kind=step.get('kind');body+=para(step['text'],'dialogue' if kind=='speak' else '')
   if step.get('delivery'):body+=para('表达方式：'+step['delivery'],'caption')
  if p.get('blocker'):body+=para('角色报告的阻碍：'+p['blocker'])
  body+='</section><p class="sources">'+link(src,'核对这名角色的实际输入')+'</p>'
 for job in r.get('actorRepairs',[]):
  body+='<details><summary>本轮原角色局部修正记录 · '+esc(job['status'])+'</summary>'
  for a in job['actors']:
   body+='<h3>'+esc(named(a['ref']))+'修正前</h3>'+''.join(para(t['text']) for t in a['previousProposal']['steps'])
   body+=para('局部判定：'+a.get('routing',{}).get('reason','尚未返回'))
   body+='<h3>修正后</h3>'+''.join(para(t['text']) for t in a.get('correctedProposal',{}).get('steps',[]))
  body+='</details>'
 body+='<section class="panel"><h3>导演裁定与已发生的结果</h3>'
 if resolved:
  body+=para(r.get('sceneAfter'))
  events=[e for e in s['events'] if e['round']==n]
  body+='<details><summary>展开本轮'+str(len(events))+'条事件及裁定依据</summary>'
  for e in events:body+='<div class="event">'+para(e['description'])+para('裁定依据：'+e.get('basis','未记录'),'caption')+'</div>'
  body+='</details>'
 else:body+=para('本轮尚未通过：下方角色回应是候选提案，不作为已发生结果。')
 body+='</section><section><h3>审查给出的判断</h3>'
 for review in r.get('resolutionReviews',[]):
  body+=para(('通过：' if review['decision']=='ready' else '退回：')+review.get('feedback',''))
  for issue in review.get('issues',[]):body+=para('责任：'+{'actor':'角色提案','director':'导演裁定'}.get(issue.get('owner'),issue.get('owner',''))+'。改善目标：'+issue.get('revisionGoal',''))
 body+='</section></article>'
body+='</main>'
(OUT/'actual-recorder-readable.html').write_text('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>白夜：真实角色运行可读版</title><style>'+style+'</style>'+body+'</html>')
print('Rendered',len(s['rounds']),'rounds;',len(packets),'actual actor packets; no reasoning fields read.')
