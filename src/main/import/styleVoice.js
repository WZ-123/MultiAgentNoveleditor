'use strict';
// Voice evidence lives in style:memory. Actor packets contain only closed,
// non-narrative performance cues: no source utterance, hidden name or history.
const kinds=['narrator','cultural','character'];
const situations=['neutral','first_meeting','request','refusal','reassurance','excitement','embarrassment','conflict','parting','relationship_change'];
const moves=['formal_address','familiar_address','indirect_request','direct_request','qualified_refusal','plain_refusal','tentative_question','counter_question','self_correction','unfinished_phrase','repetition','exclamation','understatement','polite_distance','playful_challenge','reassuring_response'];
function issues(claims,{required=false}={}){
 const result=[];
 for(const [i,c]of (claims||[]).entries())if(c.voice){
  const v=c.voice;
  if(!kinds.includes(v.kind)||!['individual','shared','uncertain'].includes(v.attribution)||['owner','trigger','function','unknown'].some(k=>typeof v[k]!=='string'||!v[k].trim())||!Array.isArray(v.actorCues)||v.actorCues.some(q=>!situations.includes(q.situation)||!moves.includes(q.move)))result.push(`claims.${i}声音归属或情境字段无效`);
  if((v.kind!=='character'||v.attribution!=='individual'||c.scope==='unknown')&&v.actorCues?.length)result.push(`claims.${i}未确定的个人声音不能投递表演提示`);
 }
 if(required&&kinds.some(kind=>!(claims||[]).some(c=>c.voice?.kind===kind)))result.push('声音须区分narrator/cultural/character；无足够依据时保留unknown及局限');
 return result;
}
function view(profile){
 const claims=profile.status==='supported'?profile.claims.filter(c=>c.voice):[];
 return {version:1,status:profile.status!=='supported'?profile.status:claims.length?'supported':'missing',claims};
}
function actorView(context,participant){
 const voice=context?.sharedSources?.find(s=>s.resourceRef==='style:memory')?.styleProfile?.voice;
 const claims=voice?.status==='supported'?voice.claims:[];
 // Use only names already stored on the canonical card. Aliases are never
 // inferred from the style sample and never travel into the actor packet.
 const namesFor=actor=>{try{const card=JSON.parse(actor.card?.content);return [card.name,card.originalName,...(Array.isArray(card.aliases)?card.aliases:[])].filter(n=>typeof n==='string'&&n.trim());}catch{return [];}};
 const actor=context?.actors?.find(a=>a.characterRef===participant.characterRef);
 const names=new Set([participant.name,...(actor?namesFor(actor):[])].filter(Boolean));
 const own=claims.filter(c=>c.voice.kind==='character'&&c.voice.attribution==='individual'&&names.has(c.voice.owner)&&c.scope!=='unknown'&&
  (context?.actors||[]).filter(a=>namesFor(a).includes(c.voice.owner)).length<=1);
 return {version:1,status:own.length?'supported':'missing',cues:own.flatMap(c=>c.voice.actorCues.map(q=>({claimId:c.id,...q}))),
  boundary:'提示只描述本人的表达选择，不是新事实、信仰或必说用语；结合合法见闻、关系与当时情绪决定是否使用。缺失时自主表演，不推断口头禅。'};
}
const format=`声音结论仍放在claims中（dimension=language或相应维度），增加voice:{kind:"narrator|cultural|character",owner:"原文说话者或叙述者；不明写未知",attribution:"individual|shared|uncertain",trigger:"何种情境、关系和情绪触发",function:"表达作用",unknown:"未知、推断界限及与译本文体的混淆",actorCues:[{situation:"${situations.join('|')}",move:"${moves.join('|')}"}]}。三类均须观察；无法归属时scope=unknown、actorCues=[]，以实际样本证据说明局限。actorCues仅为有依据的个人声音提供可迁移表演动作，不是用语词库，不含台词、姓名、秘密、剧情或信仰；只在kind=character、attribution=individual且scope非unknown时提供。`;
module.exports={kinds,situations,moves,issues,view,actorView,format};
