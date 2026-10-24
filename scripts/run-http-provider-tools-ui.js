'use strict';
const {spawn}=require('node:child_process'),path=require('node:path');
const provider=process.argv[2];if(!['deepseek','kimi'].includes(provider))throw new Error('Pass an explicitly authorized provider: deepseek or kimi; no fallback');
const root=path.resolve(__dirname,'..');const child=spawn(process.execPath,['scripts/run-project-switch-luna-ui.js'],{cwd:root,env:{...process.env,MANA_HTTP_PROVIDER:provider,MANA_PROJECT_LUNA_OUT:process.env.MANA_HTTP_PROVIDER_OUT||path.join(root,'artifacts/chat-chain-audit/http-proxy-2026-10-24',provider+'-live')},stdio:'inherit',windowsHide:true});child.on('error',error=>{console.error(error.message);process.exitCode=1;});child.on('exit',code=>process.exitCode=code??1);
