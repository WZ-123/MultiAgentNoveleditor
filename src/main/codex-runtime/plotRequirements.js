'use strict';
// A source-bound contract shared by the chat handoff, director and writer.
// Interpretation belongs to the model; offsets, identities and versions to host.
const crypto=require('node:crypto');
const {contractError}=require('./contracts');
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const string={type:'string'},array=items=>({type:'array',items});
const kinds=['background','behavior','result','psychology','plan','relationship','order','prohibition','open'];
const memoryDelivery=object({policy:{type:'string',enum:['update','preserve','unspecified']},sourceIndex:{type:'integer',minimum:0},quote:string,occurrence:{type:'integer',minimum:0}});
const schema=object({delivery:object({memory:memoryDelivery}),requirements:array(object({key:string,sourceIndex:{type:'integer',minimum:0},quote:string,occurrence:{type:'integer',minimum:0},subjectRefs:array(string),objectRefs:array(string),kind:{type:'string',enum:kinds},meaning:string,condition:string,timeScope:string,sceneScope:string,strength:{type:'string',enum:['must','direction','suggestion','open']},temporal:{type:'string',enum:['established','current','future','unspecified'],description:'established: past events/background only; current: the author explicitly specifies this character state at the present/opening of the requested scene; future: a later action or outcome. Past feelings do not imply current feelings. Keep conditions.'},authority:{type:'string',enum:['author','character_wish']},dependencies:array(string),conflicts:array(string)}))});
function schemaFor(narrative=false){const next=structuredClone(schema);if(narrative){next.properties.delivery.properties.cast=object({...structuredClone(memoryDelivery.properties),policy:{type:'string',enum:['open','closed','unspecified']}});next.properties.delivery.required.push('cast');}return next;}
for(const fields of [memoryDelivery.properties,schema.properties.requirements.items.properties]){
 fields.sourceIndex.description='Zero-based source index: 0 is the current original user request; 1 is the first later user direction, if any.';
 fields.occurrence.description='Zero-based occurrence of this exact quote in that source: 0 means its first occurrence.';
}
for(const key of ['subjectRefs','objectRefs'])schema.properties.requirements.items.properties[key].description='Only existing cast character refs. Never chapter/file/resource refs. Use [] for a constraint without a character subject/object.';
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function bind(value,texts,refs,{narrative=false}={}){
 const bad=(message,details)=>{throw contractError(message,'plot_requirements_invalid',details);};
 function shape(v,s){if(s.type==='object'){if(!v||typeof v!=='object'||Array.isArray(v)||s.required.some(k=>!Object.hasOwn(v,k))||Object.keys(v).some(k=>!Object.hasOwn(s.properties,k)))bad('剧情要求结构无效');for(const [k,child]of Object.entries(s.properties))shape(v[k],child);}else if(s.type==='array'){if(!Array.isArray(v))bad('剧情要求列表无效');v.forEach(x=>shape(x,s.items));}else if(s.type==='integer'){if(!Number.isSafeInteger(v)||v<s.minimum)bad('剧情要求来源序号无效');}else if(typeof v!==s.type||s.enum&&!s.enum.includes(v))bad('剧情要求分类无效');}
 value={delivery:{memory:{policy:'unspecified',sourceIndex:0,quote:'',occurrence:0}},...structuredClone(value)};
 if(narrative&&!value.delivery.cast)value.delivery.cast={policy:'unspecified',sourceIndex:0,quote:'',occurrence:0};
 shape(value,schemaFor(narrative));
 const memory=value.delivery.memory;
 if(memory.policy!=='unspecified'){const text=texts[memory.sourceIndex];let at=-1;if(!memory.quote.trim()||typeof text!=='string')bad('记忆交付取舍必须有用户逐字原文；sourceIndex从0开始，0为当前原始用户请求，1仅在另有用户追加指示时有效');for(let n=0;n<=memory.occurrence;n++){at=text.indexOf(memory.quote,at+1);if(at<0)bad('记忆交付取舍引文不存在；occurrence从0开始，0为首次出现，请逐字复制所选来源');}memory.source={sourceIndex:memory.sourceIndex,start:at,end:at+memory.quote.length,quote:memory.quote,sourceHash:digest(text),offsetUnit:'UTF-16'};}else if(memory.quote)bad('未指定的记忆取舍不能附明确引文');
 const keys=new Set(),allowed=new Set(refs),entries=[];
 if(narrative){const cast=value.delivery.cast;if(cast.policy==='unspecified'){if(cast.quote)bad('未指定的人物范围不能附明确引文');}else{const text=texts[cast.sourceIndex];let at=-1;if(!cast.quote.trim()||typeof text!=='string')bad('人物范围必须绑定用户原文');for(let i=0;i<=cast.occurrence;i++){at=text.indexOf(cast.quote,at+1);if(at<0)bad('人物范围引文不存在');}cast.source={sourceIndex:cast.sourceIndex,start:at,end:at+cast.quote.length,quote:cast.quote,sourceHash:digest(text),offsetUnit:'UTF-16'};}}
 for(const r of value.requirements){
  if(!r.key?.trim()||keys.has(r.key)||!r.quote?.trim()||!r.meaning?.trim()||!kinds.includes(r.kind))bad('剧情要求缺少唯一键、逐字原文或含义');
  keys.add(r.key);const text=texts[r.sourceIndex];
  if(typeof text!=='string'||!Number.isSafeInteger(r.occurrence)||r.occurrence<0)bad('剧情要求来源位置无效');
  let start=-1;for(let i=0;i<=r.occurrence;i++){start=text.indexOf(r.quote,start+1);if(start<0)bad('剧情要求逐字引文不存在',{invalidRequirement:{key:r.key,quote:r.quote,sourceIndex:r.sourceIndex,occurrence:r.occurrence},selectedSourceText:text,matchingSourceIndexes:texts.flatMap((source,index)=>source.includes(r.quote)?[index]:[])});}
  if([...r.subjectRefs,...r.objectRefs].some(ref=>!allowed.has(ref)))bad('剧情要求引用未知人物；subjectRefs/objectRefs仅允许本次cast人物引用，章节或文件约束用空数组，不填资源路径');
  const source={sourceIndex:r.sourceIndex,start,end:start+r.quote.length,quote:r.quote,sourceHash:digest(text),offsetUnit:'UTF-16'};
  entries.push({...r,source,id:'requirement:'+digest({source,kind:r.kind,subjectRefs:r.subjectRefs,objectRefs:r.objectRefs,meaning:r.meaning}).slice(0,24)});
 }
 const ids=new Map(entries.map(r=>[r.key,r.id]));
 for(const r of entries){if([...r.dependencies,...r.conflicts].some(key=>!ids.has(key)||key===r.key))bad('剧情要求依赖或冲突键无效');r.dependencies=r.dependencies.map(key=>ids.get(key));r.conflicts=r.conflicts.map(key=>ids.get(key));}
 const visiting=new Set(),done=new Set();function visit(r){if(visiting.has(r.id))bad('剧情要求依赖成环');if(done.has(r.id))return;visiting.add(r.id);for(const id of r.dependencies)visit(entries.find(x=>x.id===id));visiting.delete(r.id);done.add(r.id);}entries.forEach(visit);
 return {version:narrative?3:2,id:'plot:'+digest({texts,entries,delivery:value.delivery}),delivery:value.delivery,sources:texts.map((text,index)=>({index,text,hash:digest(text)})),requirements:entries};
}
const instructions='准确提取用户原文中的故事要求，保留留白，不创作剧情。逐条区分背景、行为、结果、心理、计划、关系方向、顺序、禁止和留白；保留条件、时间/场景范围、必须/方向/建议/留白、已成立/未来、作者要求或人物愿望、依赖和真实冲突。类别按内容而非句式判定：复合句中作者明确指定的个人情绪、认知或身体反应，应保留为psychology/behavior及其触发条件，不能因“后来/终于/最后”或结果连接词就只抽象成result，吞掉具体个人反应；必要时按原句分开。抽象关系结局仍不授权自拟每人的当前心理，未指定的内心内容不得补出。subjectRefs/objectRefs只用cast已有人物引用；未指明人物时为空。quote是sources[sourceIndex]中的连续逐字原文，occurrence是该相同引文从0开始的出现序号；不计算字符位置。key为本列表唯一键，dependencies/conflicts引用key。当作者明确设定“他此刻想做某事”或“他希望她留下”，这个人的当前意图/愿望本身是author的心理/计划要求；他希望另一人留下的结果仍只是character_wish，不升级为另一人必须留下。区分愿望本身的作者设定与愿望所指的他人结果，不因出现“想/希望”就将整条一概标成character_wish。不把“他希望她留下”变成她留下；“表面答应、心里准备离开”分为行为与内部计划。开放处不造必须完成的终点，实质歧义保留原意及限定。不提取批准、保存、篇幅为故事要求。delivery.memory单独保存用户是否要求更新人物记忆：update为明确整理/更新，preserve为明确不整理/不改，unspecified为未提；明确取舍必须用同一sources中的逐字quote、sourceIndex和occurrence绑定，不能把这项交付要求变成故事节点。未指定时quote为空。';
function forScene(contract,start,end,constraintQuotes=[]){
 const text=contract.sources[0]?.text;
 if(typeof text!=='string'||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>text.length)throw contractError('小剧场原文范围无效','plot_requirements_invalid');
 const applicableRequirementIds=contract.requirements.filter(r=>r.source.sourceIndex===0&&r.source.start<end&&r.source.end>start||constraintQuotes.some(q=>q.includes(r.quote)||r.quote.includes(q))).map(r=>r.id);
 return {...structuredClone(contract),scope:{version:1,start,end,sourceIndex:0,sourceText:text.slice(start,end),constraintQuotes:[...constraintQuotes],applicableRequirementIds}};
}
function applicable(contract){return contract?.requirements.filter(r=>!contract.scope||contract.scope.applicableRequirementIds.includes(r.id))||[];}
module.exports={schema,schemaFor,bind,instructions,forScene,applicable};
