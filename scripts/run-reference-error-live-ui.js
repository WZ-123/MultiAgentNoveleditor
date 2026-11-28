'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');
const {runManagedCase}=require('./electron-test-runner');
const root=path.resolve(__dirname,'..');
const out=path.resolve(process.env.MANA_REFERENCE_EVIDENCE_DIR||'artifacts/chat-chain-audit/delivery-flow-2026-10-21/live-ui');
const executable=process.platform==='darwin'?path.join(root,'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'):path.join(root,'node_modules/electron/dist',process.platform==='win32'?'electron.exe':'electron');
async function main(){
 const sources=['resources/codex-skills/mana-novel-workspace/SKILL.md','src/main/codex-runtime/writingPreparationStage.js','src/main/codex-runtime/candidateDelivery.js','src/main/codex-runtime/narrativeReviewJobs.js','src/main/codex-runtime/narrativeReviewHost.js','src/main/codex-runtime/codexSessionService.js','src/main/codex-runtime/chatRunLifecycle.js','src/main/codex-runtime/taskRequirements.js','src/main/codex-runtime/writingScope.js','src/main/store/chatRuns.js','src/main/mcp/writingTools.js','src/domain/modelReasoning.mjs','src/components/AiChatPanel.jsx','src/components/ProviderSettingsPanel.jsx','test/reference-error-live-ui.cjs'];
 const fingerprint=async()=>Object.fromEntries(await Promise.all(sources.map(async file=>[file,crypto.createHash('sha256').update(await fs.readFile(path.join(root,file))).digest('hex')])));
 const before=await fingerprint();await fs.mkdir(out,{recursive:true});
 await fs.writeFile(path.join(out,'source-before.json'),JSON.stringify(before,null,2));
 const result=await runManagedCase({label:'reference-error-live-ui',executable,args:['test/reference-error-live-ui.cjs','--mute-audio'],artifactRoot:out,
  startupTimeoutMs:180000,testTimeoutMs:1800000,keepUserDataOnFailure:false,env:{MANA_REFERENCE_EVIDENCE_DIR:out,MANA_DISABLE_AUDIO:'1'}});
 await fs.writeFile(path.join(out,'runner-receipt.json'),JSON.stringify(result,null,2));
 const after=await fingerprint();await fs.writeFile(path.join(out,'source-after.json'),JSON.stringify(after,null,2));
 if(JSON.stringify(before)!==JSON.stringify(after))throw new Error('Source changed during live verification');
 const completion=JSON.parse(await fs.readFile(path.join(out,'result.json'),'utf8'));
 if(result.status!=='passed'||completion.passed!==true||completion.temporaryDataRemoved!==true)throw new Error('Live reference UI incomplete; see '+out);
 console.log('reference-error-live-ui: ok ('+completion.checks.length+' checks)');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
