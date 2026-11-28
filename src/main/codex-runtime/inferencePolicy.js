'use strict';
const {contractError}=require('./contracts');
function classify(error){
 const code=String(error?.code||error?.error?.code||''),message=String(error?.message||error?.error?.message||error||'');
 if(/\bhit (?:your|the) usage limit\b/iu.test(message))return 'quota';
 if(['insufficient_quota','quota_exceeded','credit_balance_exhausted','usage_limit_reached'].includes(code)||/\b(insufficient_quota|quota_exceeded|credit_balance_exhausted)\b|余额不足|额度(?:已)?(?:耗尽|用尽)|\b(?:quota|credits?|usage limit)\b.{0,60}\b(?:exhausted|depleted|reached|exceeded)\b|insufficient (?:credit )?balance/iu.test(message))return 'quota';
 if(['turn_interrupted','ABORT_ERR'].includes(code))return 'cancelled';
 if(code==='turn_timeout')return 'timeout';
 if(error?.status===429||code==='rate_limit_exceeded'||/\brate[ _-]limit(?:[ _-]exceeded)?\b|请求(?:过于频繁|频率超限)/iu.test(message))return 'rate_limit';
 if(/\b(?:engine|server|service)\b.{0,40}\boverloaded\b|\b(?:selected )?model (?:is )?at capacity\b/iu.test(message))return 'transient';
 if(['ECONNRESET','ETIMEDOUT','ECONNREFUSED','EPIPE','UND_ERR_SOCKET'].includes(code)||error?.status>=500&&error.status<=599)return 'transient';
 return 'other';
}
function normalize(error){if(error instanceof Error)return error;const value=error&&typeof error==='object'?error:{};const next=contractError(value.message||String(error||'模型调用失败'),value.code||'inference_failed');if(value.status!=null)next.status=value.status;if(value.retryAfterMs!=null)next.retryAfterMs=value.retryAfterMs;return next;}
async function boundedCall(execute,{abortSignal,timeoutMs,deadlineAt,retryTransient=false,onActivity,attemptTimeoutMs}={}){
 const controller=new AbortController(),end=Math.min(Date.now()+timeoutMs,deadlineAt??Infinity);
 let timer,rejectStop;const stopped=new Promise((_,reject)=>{rejectStop=reject;});stopped.catch(()=>{});
 const abort=()=>{controller.abort();rejectStop(contractError('Codex one-shot 已取消','turn_interrupted'));};
 abortSignal?.addEventListener('abort',abort,{once:true});
 timer=setTimeout(()=>{controller.abort();rejectStop(contractError('Codex one-shot 总调用超时','turn_timeout'));},Math.max(0,end-Date.now()));
 try{
  if(abortSignal?.aborted)abort();
  for(let attempt=0;;attempt++){
   if(controller.signal.aborted)await stopped;
   const local=new AbortController(),attemptEnd=Math.min(end,Number.isFinite(attemptTimeoutMs)&&attemptTimeoutMs>0?Date.now()+attemptTimeoutMs:end);
   const cancelLocal=()=>local.abort();controller.signal.addEventListener('abort',cancelLocal,{once:true});
   let attemptTimer;const attemptStopped=new Promise((_,reject)=>{attemptTimer=setTimeout(()=>{reject(contractError('本次尝试超时','turn_timeout'));local.abort();},Math.max(0,attemptEnd-Date.now()));});
   try{try{onActivity?.({type:'request_queued',at:Date.now(),attempt,deadlineAt:end,attemptDeadlineAt:attemptEnd});}catch{}
    return await Promise.race([Promise.resolve().then(()=>execute(local.signal,attemptEnd,attempt)),stopped,attemptStopped]);
   }catch(original){const error=normalize(original),kind=classify(error);if(!retryTransient||attempt>0||!['transient','rate_limit',...(attemptTimeoutMs?['timeout']:[])].includes(kind)||controller.signal.aborted)throw error;
    const delay=Math.max(0,Number(error.retryAfterMs)||0);if(Date.now()+delay>=end)throw error;
    if(delay)await Promise.race([new Promise(resolve=>setTimeout(resolve,delay)),stopped]);
   }finally{clearTimeout(attemptTimer);controller.signal.removeEventListener('abort',cancelLocal);}
  }
 }finally{clearTimeout(timer);abortSignal?.removeEventListener('abort',abort);}
}
module.exports={classify,normalize,boundedCall};
