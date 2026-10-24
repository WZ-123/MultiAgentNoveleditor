'use strict';
const path=require('node:path');
require('./electron-test-runner').runElectronCase({label:'style-live-ui',flag:'--test-style-live-ui',artifactRoot:path.resolve('artifacts/style-imitation-audit/ui-live-logs'),startupTimeoutMs:60000,testTimeoutMs:3600000}).then(r=>{console.log(JSON.stringify(r));process.exitCode=r.status==='passed'?0:1;}).catch(e=>{console.error(e);process.exitCode=1;});
