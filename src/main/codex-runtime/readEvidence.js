'use strict';

function readResult(item) {
  if (item.result?.structuredContent) return item.result.structuredContent;
  try { return JSON.parse((item.result?.content || []).filter(block => block.type === 'text').map(block => block.text).join('\n')); }
  catch { return null; }
}
function contextResources(value) {
  if (value?.mode !== 'writing_context') return [];
  const actorSources = (value.actors || []).flatMap(actor => [actor.card, actor.subjectiveMemory].filter(Boolean));
  return [...(value.sharedSources || []), ...actorSources];
}

function successfulReadItems(items) {
  const expanded=(items||[]).flatMap(item=>{
    if(item.status!=='completed'||item.error||item.result?.isError)return [item];
    const sources=String(item.tool||item.toolName||item.name||'').includes('read_writing_context')?contextResources(readResult(item)):[];
    return sources.length?sources.map(source=>({...item,type:'writingContextSource',result:{structuredContent:source}})):[item];
  });
  return expanded.filter(item => item.status === 'completed' && !item.error && item.result?.isError !== true
    && (/read_novel_resource/u.test(String(item.tool || item.toolName || item.name || '')) || item.type==='roleplaySourceDelivery'&&item.origin==='host'&&!!item.executionRunId|| item.type==='writingContextSource'||item.type==='reviewSourceDelivery'&&item.origin==='host'||item.type==='writingSourceDelivery'&&item.origin==='host'&&item.purpose==='writing_preparation'&&!!item.executionRunId)
    && readResult(item)?.mode === 'content' && readResult(item)?.exists !== false && readResult(item)?.ok !== false);
}
function observedReadRefs(items) {
  return new Set(successfulReadItems(items).map(item => readResult(item).resourceRef).filter(Boolean));
}

// Reading the verified logical style view covers its writing contract, not
// the archival source bytes. Citation intervals still exclude that archive.
function styleProjection(item,resource){
 if(resource.resourceRef!=='style:memory'||!(['writingContextSource','roleplaySourceDelivery','writingSourceDelivery','reviewSourceDelivery'].includes(item.type)||String(item.tool||item.toolName||item.name||'').endsWith('read_novel_resource')&&readResult(item)?.representation==='style_profile_v2'))return false;
 const value=readResult(item);if(value.hash!==resource.sourceHash||!value.styleProfile)return false;
 const expected=require('../import/styleProfile').contextProfile(resource.content);
 const actual={...value.styleProfile,authorConstraints:value.styleProfile.authorConstraints||[],authorConstraintsStatus:value.styleProfile.authorConstraintsStatus||expected.styleProfile.authorConstraintsStatus,verification:value.styleProfile.verification||null};
 return value.content===expected.content&&require('node:util').isDeepStrictEqual(actual,expected.styleProfile);
}
function visibleStyleIntervals(content){
 const intervals=[],pattern=/\n?<!-- mana-style-profile-v2:[A-Za-z0-9+/=]+ -->/gu;let offset=0;
 for(const match of content.matchAll(pattern)){if(match.index>offset)intervals.push([Buffer.byteLength(content.slice(0,offset)),Buffer.byteLength(content.slice(0,match.index))]);offset=match.index+match[0].length;}
 if(content.slice(offset).trim())intervals.push([Buffer.byteLength(content.slice(0,offset)),Buffer.byteLength(content)]);
 return intervals;
}
function readIntervals(items, resource) {
  const bytes = Buffer.from(resource.content, 'utf8');
  const intervals = [];
  for (const item of successfulReadItems(items)) {
    const value = readResult(item);
    if(styleProjection(item,resource)){intervals.push(...visibleStyleIntervals(resource.content));continue;}
    if (value.resourceRef !== resource.resourceRef || value.hash !== resource.sourceHash || typeof value.content !== 'string') continue;
    let start = Number(value.offset || 0);
    let content = value.content;
    if (value.startLine != null) {
      const lines = resource.content.split('\n');
      if (!Number.isInteger(value.startLine) || !Number.isInteger(value.endLine) || value.startLine < 1 || value.endLine < value.startLine || value.endLine > lines.length) continue;
      start = Buffer.byteLength(lines.slice(0, value.startLine - 1).join('\n') + (value.startLine > 1 ? '\n' : ''), 'utf8');
      if (content !== lines.slice(value.startLine - 1, value.endLine).join('\n')) continue;
      if (value.endLine < lines.length) content += '\n';
    }
    const end = start + Buffer.byteLength(content, 'utf8');
    if (Number.isSafeInteger(start) && start >= 0 && end <= bytes.length && bytes.subarray(start, end).equals(Buffer.from(content, 'utf8'))) intervals.push([start, end]);
  }
  const merged = [];
  for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}
function completeReadRefs(items, resources) {
  const covered = new Set();
  for (const resource of resources) {
    if(successfulReadItems(items).some(item=>styleProjection(item,resource))){covered.add(resource.resourceRef);continue;}
    const intervals = readIntervals(items, resource);
    let end = 0;
    for (const interval of intervals.sort((a, b) => a[0] - b[0])) {
      if (interval[0] > end) break;
      end = Math.max(end, interval[1]);
    }
    if (intervals.length && end === Buffer.byteLength(resource.content, 'utf8')) covered.add(resource.resourceRef);
  }
  return covered;
}
// Input reads remain real after this task updates the input resource. Accept
// only versions named in the host's own commit receipts, never arbitrary older
// tool text. Output readback/review continues to require the current version.
function readBeforeOwnWrites(items,commits) {
  const versions=new Set((commits||[]).filter(c=>c.oldHash&&c.mode!=='create').map(c=>c.resourceRef+':'+c.oldHash));
  const groups=new Map();
  for(const item of successfulReadItems(items)) {
    const v=readResult(item),key=v.resourceRef+':'+v.hash;
    if(!versions.has(key)||typeof v.content!=='string'||v.startLine!=null)continue;
    if(!groups.has(key))groups.set(key,[]);groups.get(key).push(v);
  }
  const covered=new Set();
  for(const pages of groups.values()) {
    let bytes=Buffer.alloc(0),valid=true;
    for(const page of pages.sort((a,b)=>(a.offset||0)-(b.offset||0))) {
      const start=Number(page.offset||0),part=Buffer.from(page.content);
      if(!Number.isSafeInteger(start)||start<0||start>bytes.length){valid=false;break;}
      const overlap=Math.min(part.length,bytes.length-start);
      if(!bytes.subarray(start,start+overlap).equals(part.subarray(0,overlap))){valid=false;break;}
      if(part.length>overlap)bytes=Buffer.concat([bytes,part.subarray(overlap)]);
    }
    if(valid&&require('node:crypto').createHash('sha256').update(bytes).digest('hex')===pages[0].hash)covered.add(pages[0].resourceRef);
  }
  return covered;
}
module.exports = { completeReadRefs, contextResources, observedReadRefs, readBeforeOwnWrites, readIntervals, readResult, successfulReadItems };
