'use strict';
const crypto=require('node:crypto');
const hash=text=>crypto.createHash('sha256').update(text).digest('hex');
const marker=/\n?<!-- mana-style-profile-v2:([A-Za-z0-9+/=]+) -->\s*$/u;
const dimensions=['creativeOrientation','readerExperience','narrativeOrganization','language'];
function issuesForClaims(claims,source){
 if(!Array.isArray(claims)||!claims.length)return ['缺少claims阅读理解结论'];
 const issues=[...require('./styleVoice').issues(claims)];
 for(const [i,c]of claims.entries()){
  if(!dimensions.includes(c.dimension)||!['local','sample_tendency','unknown'].includes(c.scope)||['interpretation','mechanism','conditions','exceptions'].some(k=>typeof c[k]!=='string'||!c[k].trim()))issues.push(`claims.${i}缺少维度、支持范围或阅读理解字段`);
  if(!Array.isArray(c.evidence)||!c.evidence.length||c.evidence.some(e=>!Number.isInteger(e.startLine)||!Number.isInteger(e.endLine)||e.startLine<1||e.endLine<e.startLine||e.endLine>source.split('\n').length||typeof e.quote!=='string'||!e.quote.trim()||!source.split('\n').slice(e.startLine-1,e.endLine).join('\n').includes(e.quote)))issues.push(`claims.${i}原文引文或位置无效`);
 }
 if(dimensions.some(d=>!claims.some(c=>c.dimension===d)))issues.push('claims须覆盖四个维度；证据不足明确说明局限');
 return issues;
}
function createProfile(body,claims,source,mapping={},authorConstraints=[]){
 const issues=issuesForClaims(claims,source);if(issues.length)throw Error(issues.join('；'));
 if(!Array.isArray(authorConstraints)||authorConstraints.some(q=>typeof q!=='string'||!q.trim()||!source.includes(q)))throw Error('作者限制缺少逐字原文');
 return {version:2,...(claims.some(c=>c.voice)?{voiceVersion:1}:{}),bodyHash:hash(body),sourceHash:hash(source),sourceSnapshot:source,mapping,authorConstraints,
  claims:claims.map(c=>{const evidence=c.evidence.map(e=>({quote:e.quote,startLine:e.startLine,endLine:e.endLine})).sort((a,b)=>a.startLine-b.startLine||a.endLine-b.endLine||(a.quote<b.quote?-1:a.quote>b.quote?1:0));return {...c,evidence,id:'style-'+hash(JSON.stringify([hash(source),c.dimension,c.interpretation,evidence,...(claims.some(c=>c.voice)?[c.mechanism,c.conditions,c.exceptions,c.scope,c.voice||null]:[])])).slice(0,16)};})};
}
function attachProfile(body,profile){
 if(profile.bodyHash!==hash(body))throw Error('文风正文与依据版本不一致');
 // A single approved resource carries its immutable evidence through merge/copy.
 return body+'\n<!-- mana-style-profile-v2:'+Buffer.from(JSON.stringify(profile)).toString('base64')+' -->';
}
function readProfile(content=''){
 const match=marker.exec(content);if(!match){const loose=/\n?<!-- mana-style-profile-v2:[A-Za-z0-9+/=]+ -->/gu;const has=loose.test(content);return {body:has?content.replace(loose,''):content,status:has?'stale_evidence':'legacy_missing',claims:[]};}
 const body=content.slice(0,match.index);
 try{
  const p=JSON.parse(Buffer.from(match[1],'base64').toString());
  if(p.version!==2||p.sourceHash!==hash(p.sourceSnapshot)||issuesForClaims(p.claims,p.sourceSnapshot).length||(p.authorConstraints||[]).some(q=>typeof q!=='string'||!q.trim()||!p.sourceSnapshot.includes(q)))throw Error('stale');
  if(p.voiceVersion===1&&JSON.stringify(createProfile(body,p.claims,p.sourceSnapshot,p.mapping,p.authorConstraints).claims)!==JSON.stringify(p.claims))throw Error('stale_claims');
  const status=p.bodyHash===hash(body)?'supported':'stale_evidence';
  return {body,status,claims:status==='supported'?p.claims:[],profile:p};
 }catch{return {body,status:'stale_evidence',claims:[]};}
}
function contextProfile(content){const p=readProfile(content);return {content:p.body,styleProfile:{version:2,status:p.status,claims:p.claims,voice:require('./styleVoice').view(p),sourceHash:p.profile?.sourceHash||null,authorConstraints:p.profile?.authorConstraints||[],authorConstraintsStatus:Array.isArray(p.profile?.authorConstraints)?'supported':'missing',verification:p.profile?.verification||null}};}
module.exports={hash,dimensions,issuesForClaims,createProfile,attachProfile,readProfile,contextProfile};
