'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
process.env.MANA_TEST_RENDERER_ROOT ||= path.resolve('.cache/style-workflow-ui-dist');
const out=path.resolve(process.env.MANA_STYLE_UI_ARTIFACT_ROOT||'artifacts/style-imitation-audit/sampling-2026-10-23/ui');
require('./electron-test-runner').runElectronCase({label:'style-workflow-ui',flag:'--test-style-workflow-ui',artifactRoot:out,startupTimeoutMs:60000,testTimeoutMs:120000}).then(async result=>{await fs.writeFile(path.join(out,'receipt.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));process.exitCode=result.status==='passed'?0:1;}).catch(e=>{console.error(e);process.exitCode=1;});
