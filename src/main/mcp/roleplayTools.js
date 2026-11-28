'use strict';
const {activeTask}=require('./writingTools');
const roleplay=require('../codex-runtime/roleplaySession');
const {setTimeout: delay} = require('node:timers/promises');

async function waitForSceneProgress(run, signal, {
  read = require('../store/roleplaySessions').getProgress,
  sleep = (ms, signal) => delay(ms, undefined, {signal: signal || undefined}),
  now = Date.now, timeoutMs = 60000
} = {}) {
  if (run.roleplay?.status !== 'running') return;
  const interrupted = () => require('../codex-runtime/contracts').contractError('演绎等待已取消', 'turn_interrupted');
  if (signal?.aborted) throw interrupted();
  const first = await read(run.roleplay.id);
  if (!first || first.status !== 'running') return;
  const initial = JSON.stringify(first), deadline = now() + timeoutMs;
  let interval = 500;
  while (now() < deadline) {
    try { await sleep(Math.min(interval, deadline - now()), signal); }
    catch (error) { if (signal?.aborted) throw interrupted(); throw error; }
    if (signal?.aborted) throw interrupted();
    const latest = await read(run.roleplay.id);
    if (JSON.stringify(latest) !== initial) return;
    interval = Math.min(4000, interval * 2);
  }
}
function tool(name,description,properties,required,action){return {name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},async handler(args,ctx){const run=await activeTask(ctx);if(ctx.abortSignal?.aborted||(!ctx.expectedRunId&&ctx.runId!==run.runId))throw require('../codex-runtime/contracts').contractError('演绎工具不属于当前原生回合','roleplay_scope_denied');if(!roleplay.isRoleplay(run))throw new Error('请先选择角色扮演模式');if(action==='state'&&!(args.offset>0))await waitForSceneProgress(run,ctx.abortSignal);const value=await roleplay.request(run,action,args,ctx.abortSignal);return {structuredContent:value,content:[{type:'text',text:JSON.stringify(value)}]};}};}
const ROLEPLAY_TOOLS=[
 tool('start_roleplay','Start or resume host-orchestrated isolated director/characters/author. For a new user continuation requesting replay, set replay/fromRound and feedback here BEFORE execution; do not first restart the invalid checkpoint and then try to revise it while running. A new continuation has a distinct session ID while inheriting prior facts. plotRequirements is optional: omit it to let the host extract from the authoritative original request plus all persisted later directions; never guess source indices from only the latest chat. Returns quickly; poll get_roleplay_state until ready, paused or failed. Never author a substitute yourself.',{plotRequirements:require('../codex-runtime/plotRequirements').schema,useCurrentProfile:{type:'boolean',description:'Only for a new user-authorized attempt: start from current formal sources with current profile rather than inheriting a prior checkpoint. Does not bypass a paused active parent.'},replay:{type:'boolean',description:'New continuation only: replay from the opening when requested, keeping the original run intact.'},fromRound:{type:'integer',minimum:1,description:'New continuation only: rewind to the earliest affected round before execution.'},feedback:{type:'string',description:'Concrete user/reviewer correction for requested replay; does not grant new facts or approval.'}},[],'start'),
 tool('get_roleplay_state','Before start_roleplay in a new continuation, roleplay_missing means this parent has not yet associated its inherited session, not that the older checkpoint is lost. Call start_roleplay to associate it. Wait for a phase, round or terminal status change (bounded long poll), then read current progress and a page of confirmed events. A positive offset retrieves an existing page immediately. Running means the asynchronous host is still working: keep waiting, do not end the parent merely because setup has no actors/events yet. Ready includes the host author candidate and its version. These are author-only data; never forward the full record to characters.',{offset:{type:'integer',minimum:0}},[],'state'),
 tool('revise_roleplay','Revise the isolated author candidate using concrete user/reviewer feedback; replay=true re-enacts the scene if events must change. fromRound rewinds to that earliest affected round and invalidates all subsequent outputs. Does not save or approve.',{feedback:{type:'string'},replay:{type:'boolean'},fromRound:{type:'integer',minimum:1},target:{type:'string',enum:['writer','composition','replay']},reviewRevision:{type:'integer',minimum:1}},['feedback'],'revise'),
];
module.exports={ROLEPLAY_TOOLS,waitForSceneProgress};
