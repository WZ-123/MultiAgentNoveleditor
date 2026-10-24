'use strict';
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
app.commandLine.appendSwitch('mute-audio');if(process.platform==='darwin')app.setActivationPolicy('accessory');
app.on('web-contents-created',(_,c)=>c.setAudioMuted(true));app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
 const out=path.resolve(__dirname,'../artifacts/chat-chain-audit/white-nights-first-night-2026-10-24');
 const win=new BrowserWindow({show:false,skipTaskbar:true,width:1920,height:1200,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});win.webContents.setAudioMuted(true);
 try{await win.loadFile(path.join(out,'comparison.html'));await win.webContents.executeJavaScript('document.fonts.ready');assert.equal(win.isVisible(),false);assert.equal(win.webContents.isAudioMuted(),true);
 const state=await win.webContents.executeJavaScript('({columns:document.querySelectorAll("thead th").length,sections:document.querySelectorAll(".section").length,textLength:document.body.innerText.length,scrollWidth:document.documentElement.scrollWidth,viewport:innerWidth})');assert.equal(state.columns,4);assert(state.sections>1);assert(state.textLength>20000);assert.equal(state.scrollWidth,state.viewport);
 for(const [name,index]of [['comparison-top',null],['comparison-encounter',5]]){if(index!==null)await win.webContents.executeJavaScript('document.querySelector("#section-'+index+'").scrollIntoView()');await new Promise(r=>setTimeout(r,250));await fs.writeFile(path.join(out,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}
 await fs.writeFile(path.join(out,'comparison-ui-check.json'),JSON.stringify({...state,hidden:true,muted:true,visualReview:'pending'},null,2)+'\n');
 }finally{win.destroy();app.quit();}
}).catch(e=>{console.error(e);app.exit(1);});
