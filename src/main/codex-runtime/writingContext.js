'use strict';
const {readResource,listResourceDescriptors,parseResourceRef}=require('../mcp/novelResources');

const contextResources=value=>value?.mode==='writing_context'?[...(value.sharedSources||[]),...(value.actors||[]).flatMap(actor=>[actor.card,actor.subjectiveMemory].filter(Boolean))]:[];
async function buildWritingContext(entry,run,{includeDefaults=false,selectedCharactersOnly=false,freezeHistoricalChapters=false}={}) {
  const c=run.taskConstraints||{};let recentChapterRefs=[],deferredChapterRefs=[],characterDirectory=[],useDirectoryCast=false;
  const chapterTargets=(c.targetResourceRefs||[]).filter(ref=>ref.startsWith('chapter:'));
  const editorChapter=[run.selectionState?.resourceRef,run.editorResourceRef].find(ref=>ref?.startsWith('chapter:'));
  const historicalAnchors=chapterTargets.length?chapterTargets:editorChapter?[editorChapter]:[];
  const refs=new Set([...(c.requiredReadResourceRefs||[]),...(c.reviewTargetResourceRefs||[]),...(c.targetResourceRefs||[])]);
  for(const ref of c.allowedWriteResourceRefs||[])refs.add(ref);
  for(const ref of require('./reviewLedger').observedReadRefs(run.items||[]))refs.add(ref);
  for(const ref of [run.selectionState?.resourceRef,run.editorResourceRef]){
    if(ref&&(!freezeHistoricalChapters||!ref.startsWith('chapter:')||historicalAnchors.includes(ref)))refs.add(ref);
  }
  for(const ref of c.participantCharacterRefs||[]){refs.add(ref);refs.add('character-memory:'+ref.slice('character:'.length));}
  if(includeDefaults||!refs.size) {
    const descriptors=await listResourceDescriptors(entry,selectedCharactersOnly?{kinds:['chapter','world','outline','style']}:{});
    const chapters=descriptors.filter(r=>r.kind==='chapter');
    // The chapter store orders files by filename. Use the same insertion point
    // for a not-yet-created chapter, even when later chapters already exist.
    const firstAnchor=[...historicalAnchors].sort()[0];
    const historical=freezeHistoricalChapters&&firstAnchor?chapters.filter(ch=>ch.resourceRef<=firstAnchor):chapters;
    recentChapterRefs=historical.slice(-2).map(r=>r.resourceRef);
    if(freezeHistoricalChapters){
      deferredChapterRefs=historical.map(chapter=>chapter.resourceRef).filter(ref=>!refs.has(ref)&&!recentChapterRefs.includes(ref));
      for(const chapter of historical)refs.add(chapter.resourceRef);
    }
    for(const r of descriptors.filter(r=>['world','outline','style'].includes(r.kind)))refs.add(r.resourceRef);
    const hasChapter=descriptors.some(r=>r.kind==='chapter'&&refs.has(r.resourceRef));
    const previous=historical.at(-1);if(previous&&!hasChapter)refs.add(previous.resourceRef);
    const hasCharacters=[...refs].some(ref=>ref.startsWith('character:')||ref.startsWith('character-memory:'));
    if(includeDefaults&&!c.participantCharacterRefs?.length&&!hasCharacters){
      if(selectedCharactersOnly){
        const index=await require('../store/novelData').listCharacterIndex(entry.dir),request=run.taskRequestText||run.requestText||'';
        const matchingNames=p=>[p.name,...(p.aliases||[])].filter(name=>typeof name==='string'&&name&&request.includes(name));
        const named=index.filter(p=>matchingNames(p).length);
        // Without a named identity, keep roles available in the lightweight directory.
        // For mixed requests, a named actor and a role can both refer to actual participants.
        const matched=named.length?index.filter(p=>named.includes(p)||typeof p.role==='string'&&p.role.trim()&&request.includes(p.role.trim())):named;
        // A lone matching character can be part of normal words (夜 in 深夜).
        const mentions=new Set(named.flatMap(matchingNames));
        const [onlyName]=mentions;
        const weakMatch=mentions.size===1&&[...onlyName].length===1;
        useDirectoryCast=!matched.length||weakMatch||run.executionMode==='auto_roleplay'&&matched.length<2;
        for(const p of useDirectoryCast?[]:matched){refs.add('character:'+p.id);refs.add('character-memory:'+p.id);}
      }else for(const r of descriptors.filter(r=>['character','character-memory'].includes(r.kind)))refs.add(r.resourceRef);
    }
  }
  if(selectedCharactersOnly)for(const ref of [...refs])if(ref.startsWith('character-memory:'))refs.add('character:'+ref.slice('character-memory:'.length));
  refs.add('style:memory');
  if(freezeHistoricalChapters){
    const index=await require('../store/novelData').listCharacterIndex(entry.dir);let cursor=0;
    await Promise.all(Array.from({length:Math.min(8,index.length)},async()=>{while(cursor<index.length){const actor=index[cursor++],ref='character:'+actor.id;const card=await readResource(entry,ref);let memory=null;try{memory=await readResource(entry,'character-memory:'+actor.id);}catch(error){if(error.code!=='ENOENT'&&error.details?.reason!=='resource_not_found')throw error;}characterDirectory.push({characterRef:ref,name:actor.name,aliases:actor.aliases||[],role:actor.role||'',cardHash:card.sourceHash,memoryHash:memory?.sourceHash||null});}}));
    characterDirectory.sort((a,b)=>a.characterRef.localeCompare(b.characterRef));
  }
  const sources=await Promise.all([...refs].map(async ref=>{
    let r;
    try{r=await readResource(entry,ref)}catch(error){
      if(error.code!=='ENOENT'&&error.details?.reason!=='resource_not_found')throw error;
      return {resourceRef:ref,kind:parseResourceRef(ref).kind,mode:'content',exists:false,content:null};
    }
    return {resourceRef:ref,kind:r.kind,mode:'content',hash:r.sourceHash,offset:0,content:r.content,...(r.kind==='style'?{...require('../import/styleProfile').contextProfile(r.content),representation:'style_profile_v2'}:{})};
  }));
  const actors=new Map();const sharedSources=[];
  for(const source of sources) {
    if(!['character','character-memory'].includes(source.kind)){sharedSources.push(source);continue;}
    const id=source.resourceRef.slice(source.resourceRef.indexOf(':')+1),ref='character:'+id;
    if(!actors.has(ref))actors.set(ref,{characterRef:ref,card:null,subjectiveMemory:null,baselineMemory:run.memoryBaselines?.['character-memory:'+id]||null});
    actors.get(ref)[source.kind==='character'?'card':'subjectiveMemory']=source;
  }
  return {mode:'writing_context',recentChapterRefs,...(freezeHistoricalChapters?{characterDirectory,deferredChapterRefs,chapterHistoryBounded:true,...(useDirectoryCast?{useDirectoryCast:true}:{})}:{}),writingContract:structuredClone(require('./fictionCraft').contract),taskScope:c,editorResourceRef:run.editorResourceRef||null,sharedSources,actors:[...actors.values()],
    informationBoundary:'sharedSources供作者核对客观资料；actors中的主观记忆只属于该人物，不形成全员共享知识。baselineMemory是任务开始前状态，现场新见闻须由当前场景发生的信息传递支持。'};
}
function castCandidates(context) {
  if(context.useDirectoryCast)return context.characterDirectory.map(({characterRef,name,aliases,role})=>({characterRef,name,aliases,role:role||''}));
  return context.actors.filter(a=>typeof a.card?.content==='string').map(a=>{
    const {name,aliases,role}=JSON.parse(a.card.content);
    return {characterRef:a.characterRef,name,aliases:Array.isArray(aliases)?aliases:[],role:role||''};
  });
}
module.exports={buildWritingContext,contextResources,castCandidates};
