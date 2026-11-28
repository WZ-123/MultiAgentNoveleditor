'use strict';
const crypto=require('node:crypto');
function retire(s,shouldRetire,childDeliveryIds=[]){
 const receipts=s.sourceDeliveries||[];
 const retired=new Set([...childDeliveryIds,...receipts.filter(shouldRetire).map(receipt=>receipt.id)]);
 if(!retired.size)return;
 s.sourceDeliveries=receipts.filter(receipt=>!retired.has(receipt.id));
 s.retiredSourceDeliveryIds=[...new Set([...(s.retiredSourceDeliveryIds||[]),...retired])];
}
function publish(s,run){
 if(s.retiredSourceDeliveryIds?.length){
  const retired=new Set(s.retiredSourceDeliveryIds);
  run.items=run.items.filter(item=>!retired.has(item.id));
  s.retiredSourceDeliveryIds=[];
 }
 for(const receipt of s.sourceDeliveries||[])if(!run.items.some(item=>item.id===receipt.id))run.items.push(structuredClone(receipt));
}
function record(s,run,documents,execution){
 if(s.protocolVersion!==7)return;
 const id=execution?.runId||s.calls?.find(call=>call.threadId===execution?.threadId&&call.turnId===execution?.turnId)?.runId;
 if(!id)return; // Missing execution evidence is unknown, never a synthetic read.
 s.sourceDeliveries||=[];
 for(const document of documents||[]){
  if(document.exists===false||typeof document.content!=='string'||!document.hash)continue;
  const source={...document,mode:'content',offset:document.offset||0};
  const key=crypto.createHash('sha256').update(JSON.stringify([source.resourceRef,source.hash,source.offset,source.content])).digest('hex');
  if(s.sourceDeliveries.some(item=>item.deliveryKey===key))continue;
  s.sourceDeliveries.push({id:'roleplay-source:'+s.id+':'+key,deliveryKey:key,type:'roleplaySourceDelivery',origin:'host',executionRunId:id,threadId:execution.threadId,turnId:execution.turnId,modelId:execution.modelId||null,reasoningEffort:execution.reasoningEffort||null,status:'completed',result:{structuredContent:structuredClone(source)}});
 }
 publish(s,run);
}
module.exports={record,publish,retire};
