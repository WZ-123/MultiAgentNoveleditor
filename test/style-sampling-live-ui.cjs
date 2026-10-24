'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
module.exports=async win=>{
 const out=path.resolve('artifacts/style-imitation-audit/sampling-2026-10-23/live');
 await fs.mkdir(out,{recursive:true});
 const receipt={startedAt:new Date().toISOString(),status:'running',calls:[],checks:[],maxActive:0};
 const save=()=>fs.writeFile(path.join(out,'receipt.json'),JSON.stringify(receipt,null,2));
 const model=require('../src/main/modelConfig'),service=require('../src/main/codex-runtime').getCodexSessionService();
 const js=(fn,...args)=>win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`),sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const wait=async(fn,label,ms=30000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;const e=await js(()=>document.querySelector('[data-testid="style-page"] [role="status"]')?.innerText||'');if(e.includes('总结失败'))throw Error(e);await sleep(200);}throw Error(label);};
 const click=async s=>{await wait(()=>js(s=>{const e=document.querySelector(s);return e&&!e.disabled;},s),'ready '+s);await js(s=>document.querySelector(s).click(),s);};
 const shot=async name=>{await sleep(200);const file=path.join(out,name+'.png');await fs.writeFile(file,(await win.capturePage(undefined,{stayHidden:true})).toPNG());console.log('TEST_SCREENSHOT '+file);};
 let original,active=0;
 try{
  assert(!win.isVisible());assert(win.webContents.isAudioMuted());await save();console.log('TEST_PASS style sampling live hidden muted isolated startup');
  const sourceRoot=path.join(os.homedir(),'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');
  const config=JSON.parse(await fs.readFile(path.join(sourceRoot,'model-config.json'),'utf8'));
  const conn=config.connections.find(c=>c.kind==='api'&&c.models.some(m=>m.id==='deepseek-flash')&&new URL(c.baseUrl).hostname==='api.deepseek.com');assert(conn,'specified native DeepSeek connection required');
  const credential=config.credentials.find(c=>c.id===conn.credentialId),keys=JSON.parse(await fs.readFile(path.join(sourceRoot,'secrets.json'),'utf8')),secret=keys.records[credential.secretRef];assert(secret.plain&&secret.value);
  await model.saveCredential({id:'style-sampling-live',apiKey:secret.value});await model.saveConnection({...conn,id:'style-sampling-live',credentialId:'style-sampling-live',models:[conn.models.find(m=>m.id==='deepseek-flash')]});
  for(const mode of ['responses','tools']){receipt.calls.push({kind:'probe',mode,startedAt:new Date().toISOString()});await save();await service.verifyModel({connectionId:'style-sampling-live',modelId:'deepseek-flash',mode});}
  await model.setActive({connectionId:'style-sampling-live',modelId:'deepseek-flash',reasoningEffort:'max'});
  const route=await service._defaultTaskRoute();assert.equal(route.model.id,'deepseek-flash');assert.equal(route.reasoningEffort,'max');receipt.route={model:route.model.id,effort:route.reasoningEffort,baseUrl:route.connection.baseUrl};
  original=service.runOneShot.bind(service);service.runOneShot=async opts=>{
   const row={kind:opts.purpose,startedAt:new Date().toISOString(),sourceCharacters:opts.sourceDocuments?.find(d=>d.name==='source.txt')?.text.length,documents:opts.sourceDocuments?.map(d=>d.name),toolCalls:0};receipt.calls.push(row);active++;receipt.maxActive=Math.max(receipt.maxActive,active);await save();
   try{const r=await original({...opts,onActivity:event=>{if(event.type==='tool_completed')row.toolCalls++;opts.onActivity?.(event);}});assert.equal(r.modelId,'deepseek-flash');row.threadId=r.threadId;row.completedAt=new Date().toISOString();return r;}catch(e){row.error=e.message;throw e;}finally{active--;await save();}
  };
  const data=require('../src/main/store/novelData'),novels=require('../src/main/store/novels');
  const entry=await novels.createNovel({title:'文风采样与并行实测',dir:path.join(process.env.MANA_USER_DATA_ROOT,'style-sampling-live')});
  // Materially safer live fixture: all prose is generated here from fictional
  // sentences. No real novel or previously collected manuscript is read/sent.
  const originals={},places=['旧车站','河边书店','石桥','邮局','钟楼','码头','茶铺','花园','档案室'];
  for(let n=1;n<=9;n++){
   const paragraphs=Array.from({length:90},(_,i)=>{
    const place=places[(n+i)%places.length],other=places[(n+i+1)%places.length];
    return `雨停的时候，林舟走到了${place}。他先看门槛，再看台阶上的水痕，最后把那把没有打开的伞放在墙边。城里的人总说路很近，他今天却走了许久。\n“明天还来吗？”看门人问。林舟没有立刻回答，只把口袋里的车票折了一次。“等灯亮了再说。”他望着${other}的方向。风从街角过来，将纸上的墨迹吹干了。`;
   });
   const text=paragraphs.join('\n\n'),name=`chapter-${String(n).padStart(3,'0')}.md`;
   await data.writeChapterWithMeta(entry.dir,name,text,{title:`虚构测试样本${n}`});originals[name]=await data.readChapter(entry.dir,name);
  }
  receipt.sourceMaterial='9 synthetic fictional chapters generated entirely by this test; no user manuscript or prior corpus read';
  await data.writeStyleMemory(entry.dir,'实测前原有文风。');await novels.openNovel(entry.id);await require('../src/main/store/appConfig').save({lastNovelId:entry.id});
  await win.webContents.reload();await wait(()=>js(()=>!!document.querySelector('button[title="在编辑器中打开文风"]')),'style entry');await click('button[title="在编辑器中打开文风"]');await click('[data-testid="style-regenerate"]');await wait(()=>js(()=>document.querySelector('[data-testid="style-sample-summary"]')?.innerText.includes('50,000')),'actual 50k distributed sample');await shot('automatic-sample');
  await click('[data-testid="style-sampling-start"]');await wait(()=>js(()=>document.querySelector('[data-testid="style-progress"]')?.innerText.includes('提取任务')),'real parallel progress',60000);await shot('parallel-progress');
  await wait(()=>js(()=>!!document.querySelector('[data-testid="fact-review"] select')),'real analysis to durable review',1800000);assert.equal(await data.readStyleMemory(entry.dir),'实测前原有文风。');await shot('candidate-review');
  const review=(await require('../src/main/import/reviewStore').list(entry.dir)).find(r=>r.kind==='style-regeneration');assert(review);assert.equal(review.sampling.sampledCharacters,50000);assert(receipt.maxActive>=2);assert.equal(review.rounds.filter(r=>r.phase==='extraction').length>=3,true);assert(review.rounds.some(r=>r.phase==='verification'));receipt.sampling=review.sampling;receipt.rounds=review.rounds.map(r=>({phase:r.phase,taskId:r.taskId,threadId:r.threadId}));
  await js(()=>{const e=document.querySelector('[data-testid="fact-review"] select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,'0');e.dispatchEvent(new Event('change',{bubbles:true}));});await wait(()=>js(()=>[...document.querySelectorAll('[data-testid="fact-review"] button')].some(b=>b.textContent.includes('确认并保存')&&!b.disabled)),'decision persisted');await js(()=>[...document.querySelectorAll('[data-testid="fact-review"] button')].find(b=>b.textContent.includes('确认并保存')).click());await wait(()=>js(()=>!document.querySelector('[data-testid="fact-review"]')),'review saved');
  const final=await data.readStyleMemory(entry.dir);assert(final.length>100);await wait(()=>js(s=>document.querySelector('[data-testid="style-page"]')?.innerText.includes(s),final),'visible final readback');await shot('saved-readback');await fs.writeFile(path.join(out,'style.md'),final);const committed=await require('../src/main/import/reviewStore').get(entry.dir,review.id);assert.equal(committed.state,'committed');for(const [name,text]of Object.entries(originals))assert.equal(await data.readChapter(entry.dir,name),text);
  await win.webContents.reload();await wait(()=>js(()=>!!document.querySelector('button[title="在编辑器中打开文风"]')),'reload style entry');await click('button[title="在编辑器中打开文风"]');await wait(()=>js(s=>document.querySelector('[data-testid="style-page"]')?.innerText.includes(s),final),'reload final persisted');await shot('reloaded-readback');
  receipt.status='passed';receipt.checks.push('automatic 50000 Unicode characters from9 synthetic chapters','parallel native read-only DeepSeek max workers','actual source/tool progress','independent consolidation/source verification','candidate before approval preserves original style','UI approval formal exact readback and reload','all source chapters unchanged');console.log('TEST_PASS real 50k style sample parallel extraction verification approval formal and reloaded readback');console.log('TEST_SUMMARY 1/1 passed, 0 failed');return {failed:0};
 }catch(error){receipt.status='failed';receipt.error=error.stack;throw error;}finally{if(original)service.runOneShot=original;receipt.finishedAt=new Date().toISOString();await save();await service.dispose();for(const name of ['model-config.json','secrets.json'])await fs.rm(path.join(process.env.MANA_USER_DATA_ROOT,name),{force:true});}
};
