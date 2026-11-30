'use strict';
const assert=require('node:assert/strict');
function jsonObjects(value){
 const out=[];
 function visit(x){if(typeof x==='string'){try{visit(JSON.parse(x));}catch{const tail=x.lastIndexOf('\n{');if(tail>=0)try{visit(JSON.parse(x.slice(tail+1)));return;}catch{}const start=x.indexOf('{'),end=x.lastIndexOf('}');if(start>=0&&end>start)try{visit(JSON.parse(x.slice(start,end+1)));}catch{}}}else if(x&&typeof x==='object'){out.push(x);for(const v of Object.values(x))visit(v);}}
 visit(value);return out;
}
function latestInput(body){const strings=[];function visit(x){if(typeof x==='string'){try{const v=JSON.parse(x);if(v&&typeof v==='object')strings.push(v);}catch{}}else if(x&&typeof x==='object')Object.values(x).forEach(visit);}visit(body.input);return strings.at(-1);}
function makeRoleplayProvider(){
 let phase=0,remaining=[],mainRevision=1,currentSession=null,actorGate=null,lastPreparationId=null,retrievedCommitted=false,ordinaryPhase=null,maintenance=null,emptyMemories=false;const identityRequests=[];
 const tool=(toolName,args={})=>({namespace:'mcp__novel_tools',toolName,arguments:args});
 return {startMaintenance(resourceRef,replacements){maintenance={resourceRef,replacements,phase:0};},identityRequests,setEmptyMemories(value){emptyMemories=value;},startOrdinary(){ordinaryPhase=0;},setActorGate(value){actorGate=value;},reset(){maintenance=null;emptyMemories=false;ordinaryPhase=null;phase=0;remaining=[];currentSession=null;lastPreparationId=null;retrievedCommitted=false;mainRevision++;},async respond(body){
  const schema=body.text?.format?.schema,props=schema?.properties;
  if(JSON.stringify(body.input).includes('Call the connection_probe tool exactly once'))return (body.input||[]).some(i=>i.type==='function_call_output')?{text:'true'}:tool('connection_probe');
  if(JSON.stringify(body.input).includes('MANA_RESPONSES_OK')&&!schema&&phase===0&&!JSON.stringify(body.tools||[]).includes('start_roleplay'))return {text:'MANA_RESPONSES_OK'};
  if(props&&(props.requirements||props.intent||props.readRequest||props.participants||props.activeCharacterRefs||props.sceneEnded||props.steps||props.needsReplay||props.entries||props.decision||Object.keys(props).every(key=>key.startsWith('character:')))){
   const input=latestInput(body);assert.ok(input,'identity JSON envelope missing');
   const tools=(body.tools||[]).map(t=>t.name||t.type);identityRequests.push({properties:Object.keys(props),input,tools});assert.equal(tools.length,0,'isolated identities must have zero tools');
   if(props.steps&&actorGate)await actorGate;
   const value=props.entries&&emptyMemories?{entries:[]}:require('./roleplay-v5').identityResponse(input,props,{revision:mainRevision});return {text:JSON.stringify(value)};
  }
  if(props?.changes){const automatic=jsonObjects(body.input).some(value=>value.theatreRecords&&Array.isArray(value.passageSequence));return {text:JSON.stringify({participantCharacterRefs:[],narrativePerspective:null,changes:[{resourceRef:'chapter:chapter-001.md',content:automatic?'甲听完乙的话，将杯子放回桌上。乙走后，他独自回想刚才的交谈。':'普通模式改写：甲收好杯子，乙离开房间。'}]})};}
  if(maintenance){
   const {resourceRef,replacements}=maintenance,step=maintenance.phase++;
   if(step===0)return tool('read_novel_resource',{resourceRef});
   if(step===1)return tool('prepare_novel_patch',{changes:[{resourceRef,replacements}]});
   if(step===2){const prepared=jsonObjects(body.input).filter(x=>x.preparedOnly&&x.patch).at(-1);assert.ok(prepared,'maintenance candidate requires review');return {customToolName:'apply_patch',input:prepared.patch};}
   if(step===3)return tool('read_novel_resource',{resourceRef});
   return {text:'资料修改已按批准结果保存并读回。'};
  }
  if(ordinaryPhase!=null){
   const step=ordinaryPhase++;
   if(step===0)return tool('read_novel_resource',{resourceRef:'chapter:chapter-001.md'});
   if(step===1)return tool('prepare_novel_patch',{changes:[{resourceRef:'chapter:chapter-001.md',content:'普通模式改写：甲收好杯子，乙离开房间。'}]});
   if(step===2){const prepared=jsonObjects(body.input).filter(x=>x.preparedOnly&&x.patch).at(-1);assert.ok(prepared,'ordinary candidate still requires review');return {customToolName:'apply_patch',input:prepared.patch};}
   if(step===3)return tool('read_novel_resource',{resourceRef:'chapter:chapter-001.md'});
   return {text:'普通模式正文已批准保存并读回。'};
  }
  if(!props&&!JSON.stringify(body.tools||[]).includes('start_roleplay'))return {text:'MANA_RESPONSES_OK'};
  if(phase===0){phase=1;return tool('start_roleplay');}
  if(phase===1){
   const states=jsonObjects(body.input).filter(x=>x.id&&Array.isArray(x.participants)&&typeof x.eventCount==='number');
   if(!currentSession&&states.length)currentSession=states.at(-1).id;
   const ready=states.filter(x=>x.id===currentSession&&x.status==='ready'&&x.candidate).at(-1);
   if(!ready)return tool('get_roleplay_state');
   phase=2;remaining=ready.candidate.resourceRefs||Object.keys(ready.candidate.contents);return tool('prepare_novel_patch',{roleplaySessionId:ready.id,roleplayRevision:ready.candidate.revision});
  }
  if(phase===2){
   const result=jsonObjects(body.input).filter(x=>x.preparedOnly&&x.patch).at(-1);if(!result){const errors=jsonObjects(body.input).filter(x=>x.isError||x.errorCode||x.code).slice(-3).map(x=>({code:x.errorCode||x.code,error:x.error,message:x.message,content:x.content}));throw new Error('No reviewed roleplay patch '+JSON.stringify(errors).slice(0,1800));}lastPreparationId=result.preparationId;phase=3;return {customToolName:'apply_patch',input:result.patch};
  }
  if(phase===3&&!retrievedCommitted){retrievedCommitted=true;return tool('prepare_novel_patch',{preparationId:lastPreparationId});}
  if(phase===3&&remaining.length)return tool('read_novel_resource',{resourceRef:remaining.shift()});
  return {text:'角色扮演正文和各人记忆已按批准结果读回。'};
 }};
}
function transportObject(value) {
  const prelude = typeof value === 'string' && value.match(/(?:^|\r?\n)Output:[ \t]*\r?\n/);
  if (typeof value === 'string') {
    try {
      value = JSON.parse(prelude ? value.slice(prelude.index + prelude[0].length) : value);
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function nativeError(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.isError !== true && value.success !== false && !value.error && !(value.ok === false && value.code)) return null;
  const error = value.error && typeof value.error === 'object' && !Array.isArray(value.error) ? value.error : {};
  const code = error.code || value.code || 'tool_error';
  const message = error.message || (typeof value.error === 'string' ? value.error : undefined) || value.message || JSON.stringify(value);
  return { code, message: String(message) };
}

function nativeToolFailure(item) {
  const output = transportObject(item?.output);
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const structured = output.structuredContent;
    const structuredFailure = nativeError(structured);
    if (structuredFailure) return structuredFailure;
    if (output.isError === true || structured?.isError === true) {
      const contents = [
        ...(Array.isArray(output.content) ? output.content : []),
        ...(Array.isArray(structured?.content) ? structured.content : []),
      ];
      for (const content of contents) {
        if (content?.type !== 'text' || typeof content.text !== 'string') continue;
        const failure = nativeError(transportObject(content.text));
        if (failure) return failure;
      }
    }
    const failure = nativeError(output);
    if (failure) return failure;
  }
  if (['failed', 'error'].includes(item?.status)) return { code: item.status, message: JSON.stringify(item) };
  return null;
}

function matchesNativeToolFailure(item, expectedCode) {
  return nativeToolFailure(item)?.code === expectedCode;
}

module.exports={makeRoleplayProvider,jsonObjects,nativeToolFailure,matchesNativeToolFailure};
