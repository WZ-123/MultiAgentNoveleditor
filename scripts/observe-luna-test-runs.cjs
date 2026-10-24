'use strict';
// Optional read-only observer of this QA's own temporary run records. Never reads
// credentials, edits live state, or controls a client. Stops on QA cleanup.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const [root,output]=process.argv.slice(2);
if(!root||!output||!path.basename(root).startsWith('mana-luna-execution-'))throw Error('explicit QA temporary root and evidence output required');
const source=path.join(root,'data/chat-runs'),hashes=new Map(),started=Date.now();fs.mkdirSync(output,{recursive:true});
const timer=setInterval(()=>{
 if(!fs.existsSync(root)||Date.now()-started>3000000){clearInterval(timer);return;}
 if(!fs.existsSync(source))return;
 for(const file of fs.readdirSync(source).filter(f=>/^[a-f0-9]{64}\.json$/u.test(f))){
  try{const text=fs.readFileSync(path.join(source,file),'utf8');JSON.parse(text);const hash=crypto.createHash('sha256').update(text).digest('hex');if(hashes.get(file)===hash)continue;fs.writeFileSync(path.join(output,file),text);hashes.set(file,hash);}catch(error){if(!['ENOENT','SyntaxError'].includes(error.code||error.name))throw error;}
 }
},500);
