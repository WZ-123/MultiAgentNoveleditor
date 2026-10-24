'use strict';
const path=require('node:path');
if(!process.argv.includes('--authorized-temporary-auth'))throw new Error('Explicit temporary-auth authorization required');
process.env.MANA_SOURCE_LIVE_AUTH_APPROVED='1';
process.env.MANA_STUDY_CODEX_BINARY=process.env.MANA_STUDY_CODEX_BINARY||'/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
process.env.MANA_TEST_RENDERER_ROOT=path.resolve('.cache/source-authority-live-dist');
require('./electron-test-runner').runElectronCase({appRoot:path.resolve(__dirname,'..'),label:'source-authority-live-ui',artifactRoot:path.resolve(process.env.MANA_SOURCE_LIVE_OUT||'artifacts/data-import-safety-audit/source-authority-2026-10-20/live-followup/round-1'),flag:'--test-source-authority-live-ui',startupTimeoutMs:60000,testTimeoutMs:1800000,teardownTimeoutMs:20000,keepUserDataOnFailure:false}).then(result=>{console.log(JSON.stringify(result));process.exitCode=result.status==='passed'?0:1;}).catch(error=>{console.error(error);process.exitCode=1;});
