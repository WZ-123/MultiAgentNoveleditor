'use strict';
const {spawnSync}=require('node:child_process'),path=require('node:path');
const root=path.resolve(__dirname,'..'),out=process.env.MANA_NARRATIVE_EVIDENCE_DIR||path.join(root,'artifacts/narrative-state-ui');
const env={...process.env,MANA_NARRATIVE_STATE:undefined,MANA_DISABLE_AUDIO:'1',MANA_ROLEPLAY_EVIDENCE_DIR:path.join(out,'roleplay'),MANA_ROLEPLAY_RESTART_OUT:path.join(out,'restart'),MANA_THREE_MODE_UI_EVIDENCE_DIR:path.join(out,'three-modes'),MANA_TEST_RENDERER_ROOT:path.join(root,'.cache/roleplay-dist')};
const electron=path.join(root,'node_modules/electron/dist',process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':process.platform==='win32'?'electron.exe':'electron');
function run(binary,args,extra={}){const r=spawnSync(binary,args,{cwd:root,env:{...env,...extra},stdio:'inherit',windowsHide:true,timeout:600000});if(r.error)throw r.error;if(r.status!==0)process.exit(r.status??1);}
run(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'build','--outDir','.cache/roleplay-dist']);
run(electron,[path.join(root,'test/roleplay-ui.cjs'),'--mute-audio'],{ELECTRON_RUN_AS_NODE:undefined});
run(process.execPath,[path.join(root,'scripts/run-roleplay-restart-ui.js')]);
run(electron,[path.join(root,'test/three-writing-modes-ui.cjs'),'--mute-audio'],{ELECTRON_RUN_AS_NODE:undefined});
