'use strict';
const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
app.commandLine.appendSwitch('mute-audio');if(process.platform==='darwin')app.setActivationPolicy('accessory');
const out=path.resolve(__dirname,'../artifacts/chat-chain-audit/natural-fiction-2026-10-24/postwrite');
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,skipTaskbar:true,width:2240,height:1300,webPreferences:{backgroundThrottling:false}});win.webContents.setAudioMuted(true);
 try{await fs.mkdir(path.join(out,'reading-ui'),{recursive:true});await win.loadFile(path.join(out,'comparison.html'));
  const state=await win.webContents.executeJavaScript(`({paragraphs:document.querySelectorAll('td p[id]').length,columns:document.querySelectorAll('thead th').length,overflow:document.documentElement.scrollWidth>innerWidth,viewport:innerWidth,tableWidth:document.querySelector('table').scrollWidth,head:document.querySelector('h1').innerText})`);
  assert.equal(state.paragraphs,321);assert.equal(state.columns,5);assert.equal(state.overflow,false);assert(!win.isVisible());assert(win.webContents.isAudioMuted());
  for(const [file,id]of [['opening',null],['encounter','section-2'],['voices','section-4']]){if(id)await win.webContents.executeJavaScript(`document.getElementById(${JSON.stringify(id)}).scrollIntoView({block:'start'})`);await win.webContents.executeJavaScript('new Promise(r=>setTimeout(r,150))');await fs.writeFile(path.join(out,'reading-ui',file+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}
  await fs.writeFile(path.join(out,'reading-ui/result.json'),JSON.stringify({passed:true,...state,hidden:!win.isVisible(),muted:win.webContents.isAudioMuted(),visualReview:'pending'},null,2));
 }finally{win.destroy();app.quit();}
}).catch(error=>{console.error(error);app.exit(1);});
