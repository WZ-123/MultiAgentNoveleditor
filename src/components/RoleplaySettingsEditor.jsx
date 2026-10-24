import React, {useEffect, useMemo, useState} from 'react';
import {ROLEPLAY_PROFILES,ROLEPLAY_MODULES,resolveRoleplayProfile,normalizeRoleplaySettings} from '../domain/roleplayProfiles.mjs';
const labels={persona:'人设表达',style:'语言风格',examples:'响应示例',direction:'导演指导呈现'};
const field='mt-1 w-full min-w-0 rounded border border-white/15 bg-[#181b22] p-2 text-xs text-gray-100';
export default function RoleplaySettingsEditor({connection,revision,onSaved,disabled}){
 const [modelId,setModelId]=useState(''),[settings,setSettings]=useState(normalizeRoleplaySettings()),[provider,setProvider]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
 const target=modelId?connection.models.find(m=>m.id===modelId):connection;
 useEffect(()=>{setSettings(normalizeRoleplaySettings(target?.roleplay));setProvider(connection.roleplayProvider||'');setError('');},[connection,modelId]);
 const profile=useMemo(()=>resolveRoleplayProfile({...connection,roleplayProvider:provider,...(!modelId?{roleplay:settings}:{})},modelId?{...target,roleplay:settings}:{}),[connection,modelId,target,settings,provider]);
 async function save(reset=false){setBusy(true);setError('');try{const next=await window.mana.modelConfig.saveRoleplaySettings({connectionId:connection.id,modelId:modelId||null,settings:reset?{profileId:'auto',overrides:{}}:settings,provider:reset&&!modelId?'':provider,expectedRevision:revision});onSaved(next);setMessage(reset?'已恢复此层默认配置。':'已保存；当前运行继续使用原配置，新演绎使用此配置。');}catch(e){setError(e.message);}finally{setBusy(false);}}
 return <details data-testid="roleplay-settings" className="rounded-lg border border-violet-400/20 p-3 text-xs">
  <summary className="cursor-pointer text-violet-200">角色扮演配置 · {profile.name}</summary>
  <div className="mt-3 space-y-3">
   <label className="block">配置范围<select aria-label="角色配置范围" value={modelId} disabled={busy||disabled} onChange={e=>{setModelId(e.target.value);setMessage('');}} className={field}><option value="">服务默认（供模型继承）</option>{connection.models.map(m=><option key={m.id} value={m.id}>{m.name||m.id}</option>)}</select></label>
   <label className="block">服务商身份<select aria-label="角色配置服务商" value={provider} disabled={busy||disabled} onChange={e=>setProvider(e.target.value)} className={field}><option value="">按服务识别</option>{ROLEPLAY_PROFILES.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <label className="block">默认方案<select aria-label="角色扮演方案" value={settings.profileId} disabled={busy||disabled} onChange={e=>setSettings({...settings,profileId:e.target.value})} className={field}><option value="auto">自动匹配 / 继承</option>{ROLEPLAY_PROFILES.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <p className="break-words text-gray-400" data-testid="roleplay-effective">生效：{profile.name} · 版本 {profile.version} · 来源：{({model:'模型选择',connection:'服务选择',provider:'服务商默认'})[profile.selectionSource]}。<a className="text-blue-300 underline" href={profile.source} target="_blank" rel="noreferrer">默认值参考</a></p>
   <p className="text-gray-500">可编辑表达方式；人物资料和每轮任务由小说与导演提供。{profile.scope}</p>
   {ROLEPLAY_MODULES.map(key=><label key={key} className="block">{labels[key]}<textarea aria-label={labels[key]} rows={3} maxLength={16000} disabled={busy||disabled} className={field} value={settings.overrides[key]??profile.modules[key]} onChange={e=>setSettings({...settings,overrides:{...settings.overrides,[key]:e.target.value}})}/>{Object.hasOwn(settings.overrides,key)&&<button type="button" className="mt-1 text-blue-300" onClick={()=>{const overrides={...settings.overrides};delete overrides[key];setSettings({...settings,overrides});}}>继承此模块</button>}</label>)}
   <details><summary className="cursor-pointer text-gray-400">生效内容预览</summary><pre data-testid="roleplay-profile-preview" className="mt-2 whitespace-pre-wrap break-words rounded bg-black/20 p-3">{ROLEPLAY_MODULES.map(k=>`${labels[k]}：${profile.modules[k]}`).join('\n\n')}</pre></details>
   <div className="flex flex-wrap gap-3"><button type="button" disabled={busy||disabled} onClick={()=>save()} className="rounded bg-violet-600 px-3 py-2 disabled:opacity-40">保存角色配置</button><button type="button" disabled={busy||disabled} onClick={()=>save(true)} className="rounded border border-white/15 px-3 py-2 disabled:opacity-40">恢复此层默认</button></div>
   {error&&<p role="alert" className="text-rose-300">{error}</p>}{message&&<p role="status" className="text-emerald-300">{message}</p>}
  </div>
 </details>;
}
