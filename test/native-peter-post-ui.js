'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const defaultReadback='artifacts/data-import-safety-audit/native-import-2026-10-23/peter-rabbit/live-v2/formal-import.json';
async function guardedOwner() {
  const dir=process.env.MANA_PETER_POST_DIR;assert.ok(dir,'MANA_PETER_POST_DIR required');
  assert.ok(dir.includes('mana-import-enrichment-live-ui-')&&dir.includes('/real-novel-projects/'),'only the isolated real import project');
  const previous=JSON.parse(await fs.readFile(path.resolve(process.env.MANA_PETER_IMPORT_READBACK||defaultReadback),'utf8'));
  assert.equal(previous.run.state,'completed');assert.equal(path.resolve(dir),path.resolve(previous.run.result.dir),'exact original formal-import owner');
  assert.equal(path.resolve(dir),path.resolve(previous.run.result.receipt.targetDir),'original promotion target');
  const meta=JSON.parse(await fs.readFile(path.join(dir,'world/meta.json'),'utf8'));
  const audit=JSON.parse(await fs.readFile(path.join(dir,'.mana/reviews',meta._factReviewId+'.json'),'utf8'));
  assert.equal(path.resolve(dir),path.resolve(audit.root),'exact formal review owner before any runtime work');
  assert.equal(audit.kind,'analysis');assert.equal(audit.state,'committed');assert.ok(audit.receipt);
  assert.ok(audit.fields.every(field=>audit.decisions[field.id]===0),'every original candidate was accepted without repair or manual rejection');
  return {dir,previous,meta,audit};
}
module.exports=async function({win,ui,shot,out,service}) {
  const {dir,previous,meta,audit:diskAudit}=await guardedOwner();
  const auditFile=path.join(dir,'.mana/reviews',diskAudit.id+'.json'),auditBytes=await fs.readFile(auditFile,'utf8');
  const audit=await require('../src/main/import/reviewStore').get(dir,diskAudit.id);
  const runOneShot=service.runOneShot;let modelCalls=0;
  service.runOneShot=async()=>{modelCalls++;throw Error('Peter post-readback forbids model calls or candidate regeneration');};
  const write=(name,value)=>fs.writeFile(path.join(out,name),JSON.stringify(value,null,2)+'\n');
  try {
    const data=require('../src/main/store/novelData'),novels=require('../src/main/store/novels');
    const entry=await novels.importExistingNovel(dir);await novels.openNovel(entry.id);await require('../src/main/store/appConfig').save({lastNovelId:entry.id});
    assert.equal(entry.id,previous.run.result.receipt.projectId);
    const cards=await data.listCharacters(dir),world=await data.readWorld(dir),timeline=await data.listTimeline(dir),outline=await data.readOutlineMaster(dir),style=await data.readStyleMemory(dir);
    assert.deepEqual(cards,previous.cards);assert.deepEqual(world,previous.world);assert.deepEqual(timeline,previous.timeline);assert.equal(style,previous.style);
    const chapterFiles=await data.listChapters(dir),chapters=await Promise.all(chapterFiles.map(file=>data.readChapter(dir,file.name)));
    assert.deepEqual(chapters,previous.chapters,'opening the saved project must preserve all formal chapter bytes');
    const fixture=path.resolve('artifacts/data-import-safety-audit/native-import-2026-10-23/peter-rabbit'),manifest=JSON.parse(await fs.readFile(path.join(fixture,'source-manifest.json'),'utf8'));
    const body=await fs.readFile(path.join(fixture,manifest.bodyFile),'utf8');assert.equal(crypto.createHash('sha256').update(body).digest('hex'),manifest.bodySha256);
    const text=chapters.join('\n').replace(/\r\n/g,'\n');
    const paragraphsChecked=require('./fixtures/source-paragraph-integrity')(body,text);
    for(const ending of ['Peter was not very well during the evening.','blackberries for supper.','THE END'])assert.ok(text.includes(ending),'complete ending lost: '+ending);
    const names=cards.map(card=>card.name+' '+(card.originalName||'')+' '+(card.aliases||[]).join(' '));
    assert.equal(names.filter(name=>/Peter|彼得/iu.test(name)).length,1);assert.ok(names.some(name=>/McGregor|麦格雷戈|麦格雷格|麦先生/iu.test(name)));
    const peter=cards[names.findIndex(name=>/Peter|彼得/iu.test(name))],limits=(peter._importAuthorConstraints||[]).join('\n');
    for(const clause of ['不混入续作','准确年龄、毛色与瞳色','不得借插画或改编补写','角色台词保留英文原文','推测或寓意'])assert.ok(limits.includes(clause),'author restriction missing: '+clause);
    assert.ok(world.lore.trim());assert.ok(timeline.length);assert.ok(outline.trim(),'normalized master outline must read the approved imported outline');assert.ok(style.trim());
    const approvedOutline=audit.plan.changes.find(change=>change.relative==='outlines/main.md'||change.relative==='outlines/outline.md');assert.ok(approvedOutline?.after?.trim());
    assert.equal(outline,approvedOutline.after,'normalized outline must equal the originally accepted candidate');
    const resources=require('../src/main/mcp/novelResources'),mcpOutline=await resources.readResource(entry,'outline:master');assert.equal(mcpOutline.content,outline);assert.ok(mcpOutline.bytes>0);
    const sources=new Map();let citationsChecked=0,timelineFieldSourcesChecked=0;
    async function checkSource(source,record=true) {
      assert.ok(Array.isArray(source.citations)&&source.citations.length,'actual evidence must retain at least one full citation');
      assert.equal(source.quoteExists,true,'every accepted candidate retains anchored evidence');
      assert.ok(source.sourceFile&&!source.sourceFile.split(/[\\/]/u).includes('..'),'source remains inside formal project');
      if(!sources.has(source.sourceFile))sources.set(source.sourceFile,await fs.readFile(path.join(dir,source.sourceFile),'utf8'));
      for(const citation of source.citations) {assert.equal(citation.quoteExists,true);assert.ok(Number.isInteger(citation.sourceStart)&&citation.sourceStart>=0);assert.ok(typeof citation.quote==='string'&&citation.quote.length);assert.equal(sources.get(source.sourceFile).slice(citation.sourceStart,citation.sourceStart+citation.quote.length),citation.quote,'exact quote and offset survive formal promotion');if(record)citationsChecked++;}
    }
    for(const field of audit.fields)for(const candidate of field.candidates) {
      const checked=(candidate.sources||[]).filter(source=>Array.isArray(source?.citations));
      assert.ok(checked.length,'each accepted candidate must expose real checked citation sources');
      for(const source of candidate.sources||[]) {
        if(Array.isArray(source?.citations))await checkSource(source);
        else {assert.equal(field.jsonl,true,'only timeline legacy raw evidence maps may accompany citations');assert.deepEqual(source,candidate.value.evidence||null,'raw evidence metadata must remain intact and separate from checked citations');}
      }
      if(field.jsonl)for(const [key,entries]of Object.entries(candidate.value._analysisCandidates||{})) {
        if(key==='id')continue;
        for(const entry of entries) {
          assert.ok(entry.sources?.length,'every timeline field candidate must retain checked sources: '+key);
          for(const expected of entry.sources) {
            const projected=checked.find(source=>JSON.stringify(source)===JSON.stringify(expected));
            assert.ok(projected,'every saved timeline checked source must appear unchanged in the read projection: '+key);
            assert.deepEqual(projected,expected);await checkSource(projected,false);timelineFieldSourcesChecked++;
          }
        }
      }
    }
    assert.ok(citationsChecked>0);assert.ok(timelineFieldSourcesChecked>0);
    win.setSize(1440,960);win.webContents.setAudioMuted(true);assert.equal(win.isVisible(),false);
    await new Promise(resolve=>{win.webContents.once('did-finish-load',resolve);win.webContents.reload();});
    await ui(`await wait(()=>document.querySelector('[data-testid="codex-status"]')?.innerText.includes('deepseek-flash'),'existing authorized model visible',120000);await wait(()=>document.querySelector('button[title="在编辑器中打开角色卡"]'),'existing formal project visible');`);
    await ui(`document.querySelector('button[title="在编辑器中打开角色卡"]').click();const card=await wait(()=>document.querySelector('[data-resource-id="${peter.id}"]'),'formal Peter');card.scrollIntoView({block:'start'});await sleep(250);`);await shot('peter-formal-character');
    for(const [type,label,content]of [['world','世界观',world.lore],['outline','大纲',outline],['style','文风',style]]) {
      await ui(`const openButton=await wait(()=>document.querySelector('button[title="在编辑器中打开${label}"]'),'${label} entry');openButton.click();await wait(()=>{const edit=document.querySelector('[data-testid="data-tab-edit"][data-resource-type="${type}"][data-project-id="${entry.id}"]');return edit?.parentElement?.parentElement?.innerText.includes(${JSON.stringify(content.slice(0,100))})},'formal ${type} content visible');`);await shot('peter-formal-'+type);
    }
    assert.deepEqual(await data.listCharacters(dir),cards);assert.deepEqual(await data.readWorld(dir),world);assert.deepEqual(await data.readWorldMeta(dir),meta);assert.deepEqual(await data.listTimeline(dir),timeline);assert.equal(await data.readOutlineMaster(dir),outline);assert.equal(await data.readStyleMemory(dir),style);
    for(let index=0;index<chapterFiles.length;index++)assert.equal(await data.readChapter(dir,chapterFiles[index].name),chapters[index]);
    assert.equal(await fs.readFile(auditFile,'utf8'),auditBytes,'read-only evidence projection must not rewrite the review ledger');
    assert.equal(modelCalls,0);await write('peter-post-readback.json',{projectId:entry.id,dir,originalReadback:path.resolve(process.env.MANA_PETER_IMPORT_READBACK||defaultReadback),reviewId:audit.id,acceptedFields:audit.fields.length,paragraphsChecked,citationsChecked,timelineFieldSourcesChecked,sourceFilesChecked:[...sources.keys()],cards,world,timeline,chapterFiles,chapters,outline,style,mcpOutline,modelCalls,unchanged:true});
    console.log('TEST_PASS peter-saved-import-full-body-author-evidence-ui-outline-master-readback');console.log('TEST_SUMMARY 1/1 passed, 0 failed');return {failed:0};
  }catch(error){await write('peter-post-failure.json',{error:error.stack,dir,modelCalls});throw error;}
  finally{service.runOneShot=runOneShot;}
};
module.exports.guardedOwner=guardedOwner;
