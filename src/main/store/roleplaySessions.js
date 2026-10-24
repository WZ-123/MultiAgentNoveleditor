'use strict';
const path=require('node:path');
const crypto=require('node:crypto');
const {paths}=require('./paths');
const {readJson,writeJson}=require('./jsonStore');
const transactions=require('./projectTransactions');
const directory=()=>path.join(paths().root,'roleplay-sessions');
const file=id=>path.join(directory(),crypto.createHash('sha256').update(String(id)).digest('hex')+'.json');
async function get(id){return transactions.exclusive(directory(),()=>readJson(file(id),null));}
async function save(session){return transactions.transaction(directory(),async()=>{
 const prior=await readJson(file(session.id),null);
 if(prior&&(prior.generation>session.generation||prior.revision>session.revision))throw new Error('roleplay_stale_generation');
 await writeJson(file(session.id),session,{mode:0o600});
});}
module.exports={get,save,directory};
