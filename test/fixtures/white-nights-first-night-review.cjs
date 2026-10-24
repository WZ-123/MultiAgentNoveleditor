'use strict';
module.exports=async({service,route,out,save,receipt,setCase})=>{
 const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
 const dir=path.resolve(__dirname,'../../artifacts/chat-chain-audit/white-nights-first-night-2026-10-24');
 const names=['no-style-writer','style-writer','style-composition-writer'];
 const order=names.map(name=>({name,key:crypto.createHash('sha256').update('first-night-review-v1:'+name).digest('hex')})).sort((a,b)=>a.key.localeCompare(b.key));
 const paragraphs=text=>text.trim().replace(/^(?:# )?第一夜\s*/u,'').split(/\n\s*\n/u).filter(Boolean);
 const source=paragraphs(await fs.readFile(path.join(dir,'first-night-source.txt'),'utf8')).map((text,i)=>({id:'P'+String(i+1).padStart(3,'0'),text}));
 const drafts=[];for(const [i,{name}]of order.entries())drafts.push({id:['甲','乙','丙'][i],paragraphs:paragraphs(await fs.readFile(path.join(dir,'live-corrected',name+'.md'),'utf8')).map((text,j)=>({id:'D'+String(j+1).padStart(3,'0'),text}))});
 await save('blind-label-key.json',order.map(({name},i)=>({id:['甲','乙','丙'][i],file:name+'.md'})));
 const packet={source,drafts,criteria:['信息揭示','停留位置','概述范围','收束','阅读体验','事实和知情范围保真'],task:'逐篇通读，不知道生成条件。比较三个稿件与对应原文的实际阅读效果，约2000字；每稿分开写事实判断和表达判断，给段落ID及实际短引文，指出长处、关键不足与具体改善目标。比较叙述者的冲动/幻想/自我修正是否被过熟的解说取代，姑娘是否具有独立声音，是否把来源核验说明写进正文，结尾如何改变余味。事实变化引用原文P编号，不凭其他章节补全。对白改写或修辞变化本身不是事实错误。最后判断哪个稿在本场更好、优势在哪，允许无明显优势；不以长度、动作省略数、与原句相似、ready或调用次数代替质量。责任阶段写writer、composition或replay，但不猜架构标签。不要重写正文。'};
 await save('blind-reading-input.json',packet);setCase('first-night-independent-blind-reading');
 const result=await service.runOneShot({text:JSON.stringify(packet),identityInstructions:'你是独立中文小说编辑。只根据给出的正文与原文逐段阅读比较，不使用工具、外部记忆或其他作品情节；不知道实验组别。区分事实问题、表达判断、个人阅读偏好，不将作者、叙述者和人物混同。返回中文可读报告。',readOnly:true,isolatedIdentity:true,purpose:'roleplay_review',route});
 await fs.writeFile(path.join(out,'blind-reading.md'),result.text);await save('blind-reading-response.json',result);receipt.passed=true;receipt.scope='独立零工具6 Luna/max盲读，生成条件对评审隐藏；与执行者阅读分别保留';await save('result.json',receipt);
};
