'use strict';
const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
app.commandLine.appendSwitch('mute-audio');if(process.platform==='darwin')app.setActivationPolicy('accessory');app.on('web-contents-created',(_,c)=>c.setAudioMuted(true));app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
 const out=path.resolve('artifacts/chat-chain-audit/character-voice-2026-10-25');const win=new BrowserWindow({show:false,skipTaskbar:true,width:1920,height:1200,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});win.webContents.setAudioMuted(true);
 const checks=[];
 try{
  await win.loadFile(path.join(out,'comparison.html'));await win.webContents.executeJavaScript('document.fonts.ready');assert(!win.isVisible());assert(win.webContents.isAudioMuted());
  for(const [name,anchor,width]of [['comparison-top',null,1920],['comparison-voice','F038',1920],['comparison-responsive',null,900]]){
   win.setSize(width,1200);await win.webContents.executeJavaScript(anchor?`document.getElementById(${JSON.stringify(anchor)}).scrollIntoView()`:'scrollTo(0,0)');
   await new Promise(resolve=>setTimeout(resolve,300));
   const state=await win.webContents.executeJavaScript('({sections:document.querySelectorAll("main section").length,paragraphs:document.querySelectorAll("main p").length,width:innerWidth,scrollWidth:document.documentElement.scrollWidth,missing:[...document.querySelectorAll("nav a[href^=\\\"#\\\"]")].filter(a=>!document.getElementById(a.hash.slice(1))).length})');assert.equal(state.sections,4);assert(state.paragraphs>300);assert.equal(state.width,state.scrollWidth);assert.equal(state.missing,0);checks.push({name,...state});
   await fs.writeFile(path.join(out,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
  }
  await fs.writeFile(path.join(out,'reading-ui.json'),JSON.stringify({hidden:true,muted:true,checks,visualReview:'pending'},null,2));
 }finally{win.destroy();app.quit();}
}).catch(e=>{console.error(e);app.exit(1);});
