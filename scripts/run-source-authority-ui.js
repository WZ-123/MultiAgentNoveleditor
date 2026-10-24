'use strict';
const path=require('node:path');
process.env.MANA_TEST_RENDERER_ROOT=path.resolve('.cache/source-authority-ui-dist');
require('./electron-test-runner').runElectronCase({appRoot:path.resolve(__dirname,'..'),label:'source-authority-ui',artifactRoot:path.resolve(process.env.MANA_SOURCE_UI_OUT||'artifacts/data-import-safety-audit/source-authority-2026-10-20'),flag:'--test-source-authority-ui',startupTimeoutMs:60000,testTimeoutMs:120000,teardownTimeoutMs:10000,keepUserDataOnFailure:true}).then(result=>{console.log(JSON.stringify(result));process.exitCode=result.status==='passed'?0:1;}).catch(error=>{console.error(error);process.exitCode=1;});
