'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os'),fs=require('node:fs/promises');
const {execFileSync}=require('node:child_process'), project=require('node:module').createRequire(path.join(process.cwd(),'package.json'));
const first='前言内容。'.repeat(85)+'原有结尾',second='前言内容。'.repeat(85)+'修订结尾';
const [phase,root]=process.argv.slice(2);
async function child(){
  const data=path.join(root,'profile'),book=path.join(root,'fixture.txt'),marker=path.join(root,'id');
  process.env.MANA_USER_DATA_ROOT=data;
  const {ImportSagaService}=project('./src/main/import/importSaga');
  const {ImportRunStore}=project('./src/main/import/importRunStore');
  const parser=project('./src/main/import/fileParser'),staging=project('./src/main/import/stagingStorage');
  if(phase==='picked'){
    const store=new ImportRunStore();
    const create=store.create.bind(store);
    store.create=async input=>{
      const result=await create(input);assert.equal(result.state,'picked');
      await fs.writeFile(marker,result.runId);throw Object.assign(new Error('stopped after persisting selection'),{code:'EIO'});
    };
    await fs.writeFile(book,first);
    const preview=await parser.parseNovelFiles([book]);
    await assert.rejects(new ImportSagaService({store}).start({filePaths:[book],parsed:preview}),/stopped after persisting/);
    await fs.writeFile(book,second);
  }else if(phase==='parsed'){
    const id=await fs.readFile(marker,'utf8');
    const service=new ImportSagaService({staging:{...staging,createStagingProject:async()=>{throw Object.assign(new Error('stopped before staging'),{code:'EIO'});}}});
    const run=await service.resume(id);
    assert.equal(run.state,'failed');assert.equal(run.error.phase,'parsed');assert.equal(run.parsed.chapters[0].content,first);
    await fs.unlink(book);
  }else{
    const id=await fs.readFile(marker,'utf8'); const result=await new ImportSagaService().resume(id);
    assert.equal(result.state,'staged');assert.equal((await staging.getStagingProject(result.importId)).chapters[0].content,first);
    await fs.writeFile(book,second);assert.equal((await staging.checkDuplicateImport([book])).isDuplicate,false);
    await fs.writeFile(book,first);assert.equal((await staging.checkDuplicateImport([book])).existingImportId,result.importId);
  }
}
async function main(){
  if(phase)return child();
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-restart-source-capture-'));
  try{
    for(const stage of ['picked','parsed','staged'])execFileSync(process.execPath,[__filename,stage,temp],{cwd:process.cwd(),stdio:['ignore','pipe','inherit']});
    console.log('PASS three independent Node processes: captured preview persisted at picked, resumed after source edit, parsed checkpoint survives missing file, staged original bytes, duplicate matches only original edition');
  }finally{await fs.rm(temp,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
