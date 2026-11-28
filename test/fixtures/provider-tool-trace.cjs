'use strict';
// Test-only byte-preserving relay. Credentials and provider reasoning are never logged.
const http=require('node:http');
async function startProviderToolTrace(upstream,receipt,{timeoutMs=300000}={}){
 receipt.wireTrace={testOnly:true,upstream,requests:[]};
 const server=http.createServer(async(req,res)=>{try{const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=Buffer.concat(chunks),json=JSON.parse(body);const row={model:json.model,tools:(json.tools||[]).map(t=>({type:t.type,name:t.name,tools:t.tools?.map(x=>x.name)})),outputItems:[]};receipt.wireTrace.requests.push(row);const response=await fetch(upstream.replace(/\/$/,'')+req.url,{method:'POST',headers:{authorization:req.headers.authorization,'content-type':'application/json'},body,signal:AbortSignal.timeout(timeoutMs)});row.status=response.status;res.writeHead(response.status,{'content-type':response.headers.get('content-type')||'text/event-stream'});let pending='';const decoder=new TextDecoder();for await(const chunk of response.body){res.write(chunk);pending+=decoder.decode(chunk,{stream:true});let i;while((i=pending.indexOf('\n'))>=0){const line=pending.slice(0,i);pending=pending.slice(i+1);if(!line.startsWith('data:'))continue;try{const event=JSON.parse(line.slice(5));if(event.type==='response.output_item.done')row.outputItems.push({type:event.item?.type,name:event.item?.name,namespace:event.item?.namespace});}catch{}}}res.end();}catch(error){receipt.wireTrace.error=error.message;if(!res.headersSent)res.writeHead(502);res.end();}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));return {baseUrl:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(r=>server.close(r))};
}
module.exports={startProviderToolTrace};
