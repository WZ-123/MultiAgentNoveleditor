'use strict';
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough,Writable}=require('node:stream');
const {JsonRpcClient}=require('../src/main/codex-runtime/jsonRpcClient');
const Module=require('node:module'),load=Module._load;
Module._load=function(request,parent,...args){if(parent?.filename.endsWith('/codex-runtime/processManager.js')&&request==='./runtimeManifest')return {readManifest:()=>({runtimeVersion:'fixture'}),targetFor:()=>({companions:[]})};return load.call(this,request,parent,...args);};
const {CodexProcessManager}=require('../src/main/codex-runtime/processManager');Module._load=load;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function main(){
 let count=0;
 for(const failure of ['stdout-end','invalid-frame','stdin-error']){
  const children=[];
  const manager=new CodexProcessManager({binary:process.execPath,spawnImpl(){
   const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.killed=false;
   child.stdin=new Writable({write(chunk,encoding,done){const m=JSON.parse(String(chunk));if(m.id!=null)queueMicrotask(()=>child.stdout.write(JSON.stringify({id:m.id,result:{}})+'\n'));done();}});
   child.kill=()=>{child.killed=true;child.emit('close',0,null);};children.push(child);return child;
  }});
  manager._prepareIsolation=async()=>{manager.codexHome='/fixture';manager.runDirectory=process.cwd();};
  let exits=0;manager.on('exit',()=>exits++);
  const client=await manager.start(),child=children[0];
  if(failure==='stdout-end')child.stdout.end();else if(failure==='invalid-frame')child.stdout.write('INVALID JSON\n');else child.stdin.emit('error',new Error('fixture broken pipe'));
  await tick();assert.equal(client.closed,true);assert.equal(exits,1,failure+' must notify the service to settle active tool runs');assert.equal(manager.client,null);assert.equal(manager.child,null);assert.equal(child.killed,true);
  const replacement=await manager.start();assert.equal(children.length,2);child.emit('error',new Error('late old error'));assert.equal(manager.client,replacement);assert.equal(exits,1);
  await manager.stop({forceAfterMs:10});assert.equal(exits,1,'intentional stop must not fail a replacement run');count++;
 }
 const handshake=new CodexProcessManager({binary:process.execPath,spawnImpl(){const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>child.emit('close',0,null);child.stdin=new Writable({write(chunk,encoding,done){const m=JSON.parse(String(chunk));if(m.id!=null)queueMicrotask(()=>{child.stdout.write(JSON.stringify({id:m.id,result:{}})+'\n');child.stdin.emit('error',new Error('closed after initialize result'));});done();}});return child;}});
 handshake._prepareIsolation=async()=>{handshake.codexHome='/fixture';handshake.runDirectory=process.cwd();};let ready=0;handshake.on('ready',()=>ready++);await assert.rejects(handshake.start(),{code:'runtime_interrupted'});assert.equal(ready,0);count++;
 for(const failure of ['initialize-error','initialize-timeout']){
  const children=[];
  const manager=new CodexProcessManager({binary:process.execPath,handshakeTimeoutMs:25,spawnImpl(){
   const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.killed=false;
   const index=children.length;
   child.stdin=new Writable({write(chunk,encoding,done){const m=JSON.parse(String(chunk));if(m.id!=null && !(index===0&&failure==='initialize-timeout'))queueMicrotask(()=>child.stdout.write(JSON.stringify(index===0?{id:m.id,error:{code:-32000,message:'fixture initialize failed'}}:{id:m.id,result:{}})+'\n'));done();}});
   child.kill=()=>{child.killed=true;child.emit('close',0,null);};children.push(child);return child;
  }});
  manager._prepareIsolation=async()=>{manager.codexHome='/fixture';manager.runDirectory=process.cwd();};
  let ready=0;manager.on('ready',()=>ready++);
  const keepAlive=setInterval(()=>{},1000);
  try{
   await assert.rejects(manager.start(),failure==='initialize-timeout'?/timed out: initialize/:/fixture initialize failed/);
   assert.equal(manager.client,null,failure+' must discard an uninitialized transport');assert.equal(manager.child,null);assert.equal(children[0].killed,true);assert.equal(ready,0);
   const replacement=await manager.start();assert.equal(children.length,2);assert.equal(replacement.closed,false);assert.equal(ready,1);
  }finally{clearInterval(keepAlive);await manager.stop({forceAfterMs:10});}
  count++;
 }
 const stopChildren=[];
 const stopManager=new CodexProcessManager({binary:process.execPath,spawnImpl(){
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{};
  child.stdin=new Writable({write(chunk,encoding,done){const m=JSON.parse(String(chunk));if(m.id!=null)queueMicrotask(()=>child.stdout.write(JSON.stringify({id:m.id,result:{}})+'\n'));done();}});stopChildren.push(child);return child;
 }});
 stopManager._prepareIsolation=async()=>{stopManager.codexHome='/fixture';stopManager.runDirectory=process.cwd();};
 await stopManager.start();const stopping=stopManager.stop({forceAfterMs:1000});stopChildren[0].stdout.end();await tick();
 const stopReplacement=await stopManager.start();stopChildren[0].emit('close',0,null);await stopping;
 assert.equal(stopManager.client,stopReplacement,'a finishing old stop must preserve the replacement client');assert.equal(stopManager.child,stopChildren[1]);assert.equal(stopReplacement.closed,false);
 const shutdown=stopManager.stop({forceAfterMs:1000});stopChildren[1].emit('close',0,null);await shutdown;assert.equal(stopReplacement.closed,true);count++;
 const input=new PassThrough(),client=new JsonRpcClient({readable:input,writable:new PassThrough(),maxFrameBytes:100});let messages=[];client.on('notification',m=>messages.push(m));
 const frame=JSON.stringify({method:'tool/result',params:{text:'查询结果'}})+'\n';assert.ok(Buffer.byteLength(frame)<100);input.write(frame.repeat(5));assert.equal(client.closed,false,'multiple valid tool frames are not one oversized frame');assert.equal(messages.length,5);count++;
 input.write(JSON.stringify({method:'tool/result',params:{text:'长'.repeat(80)}})+'\n');assert.equal(client.closed,true);input.write(frame);assert.equal(messages.length,5,'closed transport must not deliver late tool frames');count++;
 const partial=new PassThrough(),split=new JsonRpcClient({readable:partial,writable:new PassThrough(),maxFrameBytes:100});let splitMessages=0;split.on('notification',()=>splitMessages++);
 partial.write(frame+frame.slice(0,20));partial.write(frame.slice(20));assert.equal(split.closed,false);assert.equal(splitMessages,2);partial.write('x'.repeat(101));assert.equal(split.closed,true);count++;
 const protocolInput=new PassThrough(),protocolOutput=new PassThrough();protocolOutput.resume();
 const protocolClient=new JsonRpcClient({readable:protocolInput,writable:protocolOutput});const protocolErrors=[];protocolClient.on('protocolError',error=>protocolErrors.push(error.message));
 for(let round=0;round<10;round++){
  const requests=Array.from({length:64},(_,index)=>protocolClient.request('fixture/concurrent',{round,index}));
  for(let index=63;index>=0;index--){const id=round*64+index+1;protocolInput.write(JSON.stringify({id,result:{round,index}})+'\n');}
  const results=await Promise.all(requests);assert.equal(results[0].round,round);assert.equal(results[63].index,63);
 }
 assert.equal(protocolClient.pending.size,0);assert.ok(protocolClient.seenResponseIds.size<=256,'completed response diagnostics must stay bounded across long sessions');count++;
 protocolInput.write(JSON.stringify({id:640,result:{duplicate:true}})+'\n');assert.match(protocolErrors.at(-1),/^duplicate Codex App Server response id: 640$/);count++;
 protocolInput.write(JSON.stringify({id:999999,result:{}})+'\n');assert.match(protocolErrors.at(-1),/^unknown Codex App Server response id: 999999$/);count++;
 const timedOut=protocolClient.request('fixture/timeout',{}, {timeoutMs:5});let timeoutGuard;
 try{
  await assert.rejects(Promise.race([timedOut,new Promise((_,reject)=>{timeoutGuard=setTimeout(()=>reject(new Error('fixture request did not time out')),1000);})]),{code:'runtime_unavailable'});
 }finally{clearTimeout(timeoutGuard);}
 protocolInput.write(JSON.stringify({id:641,result:{late:true}})+'\n');assert.match(protocolErrors.at(-1),/^unknown Codex App Server response id: 641$/);assert.equal(protocolErrors.length,3);count++;
 console.log('runtime-tool-transport: '+count+' cases passed (close/restart, stale child, framing, bounded response diagnostics and protocol errors)');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
