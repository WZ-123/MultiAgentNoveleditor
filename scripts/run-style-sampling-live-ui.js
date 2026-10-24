'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
process.env.MANA_STYLE_SAMPLING_LIVE='1';
process.env.MANA_TEST_RENDERER_ROOT ||= path.resolve('.cache/style-workflow-ui-dist');
const out=path.resolve('artifacts/style-imitation-audit/sampling-2026-10-23/live');
require('./electron-test-runner').runElectronCase({label:'style-sampling-live-ui',flag:'--test-style-live-ui',artifactRoot:out,startupTimeoutMs:60000,testTimeoutMs:2400000}).then(async result=>{
 await fs.writeFile(path.join(out,'runner-receipt.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));process.exitCode=result.status==='passed'?0:1;
}).catch(error=>{console.error(error);process.exitCode=1;});
