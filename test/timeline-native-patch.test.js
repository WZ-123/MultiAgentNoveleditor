'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
(async()=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-timeline-native-'));process.env.MANA_USER_DATA_ROOT=path.join(tmp,'data');
 const novels=require('../src/main/store/novels'),data=require('../src/main/store/novelData'),{readResource}=require('../src/main/mcp/novelResources');
 const {syncNativeNovelWorkspace,collectNativeNovelChanges}=require('../src/main/codex-runtime/nativeNovelWorkspace');
 const {CodexSessionService,validateNativeFileChanges}=require('../src/main/codex-runtime/codexSessionService');
 const entry=await novels.createNovel({title:'时间线原生修改闭环',dir:path.join(tmp,'novel')});await data.replaceTimeline(entry.dir,[{id:'a',title:'甲原事件',event:'甲收到信。'},{id:'b',title:'乙原事件',event:'乙出门。'}]);
 const workspace=await syncNativeNovelWorkspace(entry,path.join(tmp,'workspaces'));assert(workspace.snapshots.has('timeline:event:a'));assert(workspace.snapshots.has('timeline:all'));
 const service=new CodexSessionService();require('./fixtures/candidate-reviewer')(service);
 const run={runId:'timeline-run',threadId:'thread',turnId:'turn',entry,workspace,nativeFileItems:new Map(),approvedFileItems:new Map(),completedFileItems:new Set(),committedResources:[],taskConstraints:{allowedWriteResourceRefs:[]},items:[],text:'',persistence:'one-shot'};service.activeRuns.set(run.runId,run);
 async function patch(id,relative,content){
  const formalBefore=(await data.listTimeline(entry.dir)).map(e=>({...e}));const prior=await fs.readFile(path.join(workspace.root,relative),'utf8');await fs.writeFile(path.join(workspace.root,relative),content);
  const lines=s=>s.replace(/\n$/u,'').split('\n');const diff='@@\n'+lines(prior).map(s=>'-'+s).join('\n')+'\n'+lines(content).map(s=>'+'+s).join('\n')+'\n';const changes=[{path:relative,kind:{type:'update'},diff}],approval=service._handleServerRequest('item/fileChange/requestApproval',{threadId:'thread',turnId:'turn',itemId:id,fileChanges:changes});
  for(let i=0;i<200&&!service.pendingConfirmations.has(`timeline-run:native:${id}`);i++)await new Promise(r=>setTimeout(r,5));
  assert(service.pendingConfirmations.has(`timeline-run:native:${id}`));assert.deepEqual(await data.listTimeline(entry.dir),formalBefore,'no formal write before actual approval');
  await service.resolveConfirmation({confirmationId:`timeline-run:native:${id}`,accept:true});await approval;
  await service._onNotification({method:'item/completed',params:{threadId:'thread',turnId:'turn',item:{type:'fileChange',id,status:'completed',changes}}});
  assert.deepEqual(await collectNativeNovelChanges(workspace),[],'approved event and collection projections stay synchronized');
 }
 let event=JSON.parse((await readResource(entry,'timeline:event:a')).content);event.title='甲新事件';await patch('event-a','timeline/event-a.json',JSON.stringify(event,null,2)+'\n');
 let all=JSON.parse((await readResource(entry,'timeline:all')).content);assert.equal(all[0].title,'甲新事件');assert.equal(all[1].title,'乙原事件');assert.equal(JSON.parse(await fs.readFile(path.join(workspace.root,'timeline/events.json'),'utf8'))[0].title,'甲新事件');
 all[1].title='乙新事件';all.push({id:'c',title:'丙新增事件',event:'丙来信。'});await patch('whole','timeline/events.json',JSON.stringify(all,null,2)+'\n');
 assert.equal(JSON.parse(await fs.readFile(path.join(workspace.root,'timeline/event-b.json'),'utf8')).title,'乙新事件');assert(workspace.snapshots.has('timeline:event:c'));
 all=JSON.parse((await readResource(entry,'timeline:all')).content).filter(e=>e.id!=='c');await patch('whole-remove','timeline/events.json',JSON.stringify(all,null,2)+'\n');assert(!workspace.snapshots.has('timeline:event:c'));await assert.rejects(fs.stat(path.join(workspace.root,'timeline/event-c.json')),{code:'ENOENT'});
 assert.throws(()=>validateNativeFileChanges(workspace.root,[{path:'timeline/events.json'},{path:'timeline/event-a.json'}]),{code:'overlapping_resources'});
 const mutations=require('../src/main/mcp/mutationService');await assert.rejects(mutations.prepareChanges(entry,{reason:'overlap test',changes:[{resourceRef:'timeline:all',mode:'replace',content:'[]'},{resourceRef:'timeline:event:a',mode:'replace',content:'{}'}]}),{code:'overlapping_resources'});
 const snapshot={runId:'timeline-review',novelId:entry.id,status:'running',version:1,workspaceRoot:workspace.root,items:[],savedResources:[],taskConstraints:{operation:'edit',targetResourceRefs:['timeline:event:a']}};
 const collection=await readResource(entry,'timeline:all');snapshot.items.push({type:'mcpToolCall',tool:'read_novel_resource',status:'completed',result:{structuredContent:{...collection,mode:'content',offset:0}}});
 await require('../src/main/store/chatRuns').save(snapshot);
 const current=await readResource(entry,'timeline:event:a');const corrected=JSON.parse(current.content);corrected.title='Reviewed event';
 const reviewed=await require('./fixtures/candidate-reviewer').withHost(snapshot,entry,workspace,host=>{
  const original=host.runOneShot;host.runOneShot=async args=>{assert(!args.text.includes('"resourceRef":"timeline:all","kind"'),'the old collection must not contradict proposed event values');return original(args);};
  return require('../src/main/mcp/tools').getToolByName('prepare_novel_patch').handler({changes:[{resourceRef:current.resourceRef,baseHash:current.sourceHash,content:JSON.stringify(corrected,null,2)}]},{novel:entry,novelDir:entry.dir,expectedRunId:snapshot.runId});
 });
 assert(reviewed.structuredContent.candidateReview,'non-chapter native candidates receive independent review before an applicable patch');
 assert(reviewed.structuredContent.candidateReview.dependencies.some(d=>d.resourceRef==='timeline:all'&&d.hash===collection.sourceHash),'omitted projection remains a checked version dependency');
 assert.equal((await readResource(entry,current.resourceRef)).sourceHash,current.sourceHash,'review never approves or saves the candidate');
 await checkRefresh(entry, workspace);
 console.log('timeline-native-patch: approved event/whole changes, sibling preservation, alias add/remove, readback and overlap guards passed');
})().catch(e=>{console.error(e);process.exitCode=1});

async function checkRefresh(entry, workspace) {
  const { refreshTimelineMirrors, collectNativeNovelChanges } = require('../src/main/codex-runtime/nativeNovelWorkspace');
  const { readResource } = require('../src/main/mcp/novelResources');
  const formal = require('../src/main/store/paths').novelPaths(entry.dir).timelineEvents;
  const mirror = name => path.join(workspace.root, 'timeline', name + '.json');
  const rows = Array.from({length: 32}, (_, id) => ({ id, title: '事件' + id }));
  rows.push({ id: '0', title: '同编号第二项' }, { summary: '旧记录' });
  await fs.writeFile(formal, rows.map(row => JSON.stringify(row)).join('\n'));
  const read = fs.readFile;
  let reads = 0;
  fs.readFile = async (file, ...args) => {
    if (file === formal) reads++;
    return read(file, ...args);
  };
  try {
    await refreshTimelineMirrors(entry, workspace, ['timeline:all']);
  } finally {
    fs.readFile = read;
  }
  assert.equal(reads, 1, 'refresh projects all event mirrors from one strict read');
  const first = await readResource(entry, 'timeline:event:0');
  assert.equal(await read(mirror('event-0'), 'utf8'), first.content);
  assert.equal(workspace.snapshots.get(first.resourceRef).sourceHash, first.sourceHash);

  const before = new Map(workspace.snapshots);
  await fs.writeFile(formal, JSON.stringify(rows[0]) + '\n{');
  await assert.rejects(refreshTimelineMirrors(entry, workspace, ['timeline:event:0']), {
    code: 'timeline_corrupt', line: 2, details: { stage: 'workspace_refresh' }, message: /已保存/,
  });
  assert.deepEqual(workspace.snapshots, before);
  assert.deepEqual(await collectNativeNovelChanges(workspace), []);

  await fs.writeFile(mirror('event-1'), '未批准');
  await fs.writeFile(formal, JSON.stringify(rows[0]));
  await refreshTimelineMirrors(entry, workspace, ['timeline:event:0']);
  assert.equal(await read(mirror('events'), 'utf8'), (await readResource(entry, 'timeline:all')).content);
  assert.equal(await read(mirror('event-1'), 'utf8'), '未批准');
  assert.deepEqual(workspace.snapshots.get('timeline:event:1'), before.get('timeline:event:1'));
  assert.deepEqual((await collectNativeNovelChanges(workspace)).map(change => change.resourceRef), ['timeline:event:1']);
  await assert.rejects(fs.stat(mirror('event-2')), { code: 'ENOENT' });
}
