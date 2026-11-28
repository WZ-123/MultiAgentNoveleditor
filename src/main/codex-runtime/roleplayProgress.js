'use strict';

const store = require('../store/roleplaySessions');
const narrative = require('./narrativeState');

const permanentFailure=s=>['narrative_version_unavailable','task_scope_violation','task_write_not_requested','task_constraints_invalid','roleplay_isolation_unavailable','roleplay_creation_protocol_unavailable','roleplay_autonomy_protocol_unavailable','automatic_protocol_unavailable','roleplay_participants_invalid','participant_count_mismatch','invalid_participant_scope'].includes(s.errorCode);
function activeTheatre(s){
 return s.chapterMode==='auto_roleplay'&&s.phase==='theatre'?s.theatres?.find(t=>t.status!=='fragment_ready'):null;
}
function recordPage(session,offset=0,includeRounds=true){
 const scene=activeTheatre(session)?.session||session;
 const records=narrative.enabled(scene)&&scene.chapterMode==='auto_roleplay'&&scene.automaticPrepared&&scene.narrativeState
  ?narrative.projectNarrativeRecords(scene):scene;
 const start=Math.max(0,Math.floor(Number(offset)||0)),events=records.events.slice(start,start+20);
 const ids=new Set(events.map(event=>event.id)),nextOffset=start+20<records.events.length?start+20:null;
 const page={recordSessionId:scene.id,events,perceptions:(records.perceptions||[]).filter(row=>ids.has(row.eventId)),nextOffset};
 if(includeRounds){
  const numbers=new Set(events.map(event=>event.round));
  // A pending response or a wait-only round can have no published event yet.
  const withEvents=new Set(records.events.map(event=>event.round));
  page.rounds=(scene.rounds||[]).filter(round=>numbers.has(round.number)||nextOffset===null&&!withEvents.has(round.number));
 }
 return page;
}
function summary(s){
 const active=activeTheatre(s);
 return {id:s.id,revision:s.revision,status:s.status,phase:s.phase,round:s.round,...store.roundProgress(s),participants:s.participants?.map(p=>p.characterRef)||[],eventCount:s.events.length,participantNames:Object.fromEntries((s.participants||[]).map(p=>[p.characterRef,p.name||p.characterRef])),error:s.error||null,errorCode:s.errorCode||null,pauseReason:s.pauseReason||null,historyNotice:s.historyNotice||null,...(s.continuationOf?{continuationOf:s.continuationOf}:{}),chapterResourceRef:s.chapterResourceRef,plotProgress:s.plotProgress||[],plotPlan:s.plotPlan||[],profileName:s.roleplayProfile?.name||null,canContinue:['paused','interrupted','failed'].includes(s.status)&&!permanentFailure(s),...(narrative.enabled(s)?{stateRevision:s.narrativeState?.revision||0,sceneStatus:s.ended?'ended':'open',chapterStatus:s.status==='ready'?'candidate_ready':'incomplete',stopReason:s.pauseReason||s.errorCode||null,activeActors:s.rounds?.at(-1)?.active||[]}:{}),...(active?.session?{activeTheatre:{sceneId:active.id,...summary(active.session)}}:{})};
}

module.exports = { permanentFailure, recordPage, summary };
