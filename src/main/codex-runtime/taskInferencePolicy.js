'use strict';
const crypto=require('node:crypto');
const VERSION=1;
const low=new Set(['roleplay_requirements','roleplay_setup','roleplay_setup_personal','roleplay_memory','roleplay_memory_guidance','automatic_interaction_plan']);
function resolve(route,{purpose,taskPhase}={}){
 if(!route||route.taskReasoningPolicy!==VERSION||route.connection?.kind==='codexSubscription')return route;
 const supported=[...new Set([...(route.model?.capabilities?.reasoningEfforts||[]),...(route.model?.verification?.verifiedEfforts||[])])];
 const light=low.has(purpose)||purpose==='roleplay_director'&&taskPhase==='prepare';
 // Use only provider-declared/verified presets. In particular Kimi Pro has no
 // medium preset. Never escalate to max just because it is advertised.
 const preferences=light?['low','minimal','none','medium','high']:['high','medium','low','minimal','none'];
 const effort=preferences.find(e=>supported.includes(e));
 if(!effort||effort===route.reasoningEffort)return route;
 return {...route,runtimeFingerprint:route.runtimeFingerprint||route.fingerprint,reasoningEffort:effort,fingerprint:crypto.createHash('sha256').update(JSON.stringify({base:route.fingerprint,policy:VERSION,effort})).digest('hex')};
}
module.exports={VERSION,resolve};
