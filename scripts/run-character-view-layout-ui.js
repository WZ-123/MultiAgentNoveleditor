'use strict';
const fs=require('node:fs');
const path=require('node:path');
const artifactRoot=path.resolve('artifacts/data-import-safety-audit/character-view-layout-2026-10-21');
require('./electron-test-runner').runElectronCase({label:'character-view-layout-ui',flag:'--test-character-view-layout-ui',artifactRoot,startupTimeoutMs:60000,testTimeoutMs:120000}).then(result=>{
  fs.writeFileSync(path.join(artifactRoot,process.env.MANA_CHARACTER_VIEW_BASELINE==='1'?'before-receipt.json':'run-receipt.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));process.exitCode=result.status==='passed'?0:1;
}).catch(error=>{console.error(error);process.exitCode=1;});
