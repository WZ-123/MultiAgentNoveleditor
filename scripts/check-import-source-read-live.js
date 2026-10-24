'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-import-source-read-'));process.env.MANA_USER_DATA_ROOT=root;
 const runtime=require('../src/main/codex-runtime');const service=runtime.getCodexSessionService();
 const out=path.resolve('artifacts/data-import-safety-audit/native-import-2026-10-21/source-read-probe.json');
 try{
  await fs.mkdir(path.join(root,'codex-home'),{recursive:true,mode:0o700});await fs.copyFile(path.join(os.homedir(),'.codex/auth.json'),path.join(root,'codex-home/auth.json'));await fs.chmod(path.join(root,'codex-home/auth.json'),0o600);
  await service.accountStatus();const marker=require('node:crypto').randomUUID();
  const response=await service.runOneShot({readOnly:true,route:service._subscriptionBootstrapRoute(),purpose:'import_extraction',sourceDocuments:[{name:'source.txt',text:'原文校验标识：'+marker}],text:'先单独调用原生命令工具执行 test -e definitely-absent-source-file（预期退出码1），再调用工具读取当前目录的 source.txt，返回文件中的校验标识。标识不在本消息中，不能猜测。'});
  assert.ok(response.text.includes(marker),'native tools must actually read the source snapshot');
  assert.ok(response.items.some(i=>i.type==='commandExecution'&&i.status==='failed'),'actual recoverable command failure is required');
  assert.ok(response.items.some(i=>i.type==='commandExecution'&&i.status==='completed'),'native retry must actually read the source');
  await fs.writeFile(out,JSON.stringify({ok:true,text:response.text,items:response.items,model:response.modelId},null,2));console.log('TEST_PASS actual-native-source-file-read');
 }catch(e){await fs.writeFile(out,JSON.stringify({ok:false,error:e.stack},null,2));throw e;}
 finally{await runtime.disposeCodexSessionService();await fs.rm(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
