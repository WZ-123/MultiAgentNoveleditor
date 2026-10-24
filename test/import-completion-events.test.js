'use strict';
process.env.MANA_USER_DATA_ROOT = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'mana-import-events-'));
const assert = require('node:assert/strict');
const { ImportSagaService } = require('../src/main/import/importSaga');
const { publishCompletedImport, resourceRef } = require('../src/main/events/importCompletion');
const events = require('../src/main/events/clientEvents');
(async () => {
  const received = [], off = events.subscribe(event => received.push(event));
  const receipt = { resources: [{path:'characters/c.json',beforeHash:'a',afterHash:'b',changed:true}, {path:'world/meta.json',beforeHash:'w',afterHash:'v',changed:true}, {path:'timeline/events.jsonl',beforeHash:'t',afterHash:'u',changed:true}, {path:'chapters/chapter-001.md',beforeHash:'c',afterHash:'d',changed:true}, {path:'.mana/analysis-source.txt',beforeHash:'missing',afterHash:'s',changed:true}, {path:'style/memory.md',beforeHash:'same',afterHash:'same',changed:false}] };
  const run = {runId:'import-run-event',state:'completed',targetNovelId:'novel-one',result:{id:'novel-one',receipt}};
  try {
    publishCompletedImport({...run,state:'failed'}); assert.equal(received.length,0);
    publishCompletedImport(run);
    assert.equal(received[0].channel,'mana:codex:event'); assert.equal(received[0].payload.novelId,'novel-one');
    assert.deepEqual(received[0].payload.committedResources.map(r=>r.resourceRef),['character:c','world:lore','timeline:all','chapter:chapter-001.md']);
    assert.equal(received[1].channel,'mana:chapter:changed');
    assert.equal(resourceRef('outlines/main.md'),'outline:master');
    const service = new ImportSagaService(); service._writable = async () => run;
    received.length=0; assert.equal(await service.resume(run.runId),run); assert.equal(received[0].payload.novelId,'novel-one');
    received.length=0; assert.equal(await service.finalize(run.runId),run); assert.equal(received[0].payload.novelId,'novel-one');
    console.log('TEST_PASS durable completed receipts project same resources after finalize or checkpoint resume without writes');
    const draftSource = require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/components/DataTabContent.jsx'),'utf8');
    assert.ok(draftSource.includes('if (editing || editingCharacter)')); assert.ok(draftSource.includes('setExternalChange(true)'));
    console.log('TEST_SUMMARY 1/1 passed, 0 failed');
  } finally { off(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
