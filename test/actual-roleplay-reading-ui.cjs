'use strict';
const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
app.commandLine.appendSwitch('mute-audio');if(process.platform==='darwin')app.setActivationPolicy('accessory');
const out=path.resolve(__dirname,'../artifacts/chat-chain-audit/white-nights-auto-actual-2026-10-24');
app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,skipTaskbar:true,width:1500,height:1100,webPreferences:{backgroundThrottling:false}});win.webContents.setAudioMuted(true);const results=[];try{
 await fs.mkdir(path.join(out,'reading-ui'),{recursive:true});
 for(const file of ['comparison','actual-recorder','drafts']){await win.loadFile(path.join(out,file+'.html'));const state=await win.webContents.executeJavaScript(`({text:document.body.innerText,overflow:document.documentElement.scrollWidth>innerWidth,details:document.querySelectorAll('details').length})`);assert(!state.overflow);assert(state.text.length>100);if(file==='comparison')assert(state.text.includes('尚未产出完整章节'));else await win.webContents.executeJavaScript(`document.querySelector('details').open=true`);assert(!win.isVisible());assert(win.webContents.isAudioMuted());await new Promise(r=>setTimeout(r,200));await fs.writeFile(path.join(out,'reading-ui',file+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());results.push({file,overflow:state.overflow,details:state.details});}
 await fs.writeFile(path.join(out,'reading-ui/result.json'),JSON.stringify({passed:true,hidden:true,muted:true,results,visualReview:'pending'},null,2));
 }finally{win.destroy();app.quit();}}).catch(e=>{console.error(e);app.exit(1);});
