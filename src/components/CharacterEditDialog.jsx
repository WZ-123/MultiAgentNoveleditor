import React, { useState } from 'react';
import { createCharacterDraft, finishCharacterDraft } from './characterFormDraft.mjs';
const formDrafts = new Map();
import { Loader2, Plus, Save, Trash2, X } from 'lucide-react';

const GENDER_OPTIONS = ['', '女', '男', '非二元/其他', '未知'];

function Field({ label, value, onChange, placeholder = '', multiline = false, rows = 3 }) {
  const className = 'block min-w-0 w-full rounded border border-vscode-panel-border bg-vscode-sidebar px-2 py-1.5 text-xs text-gray-200 outline-none focus:border-blue-500';
  return (
    <label className="block min-w-0 space-y-1">
      <span className="text-[11px] text-gray-400">{label}</span>
      {multiline ? (
        <textarea
          value={value || ''}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          rows={rows}
          className={`${className} character-edit-textarea resize-y leading-relaxed`}
        />
      ) : (
        <input
          value={value || ''}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          className={className}
        />
      )}
    </label>
  );
}

export function CharacterEditDialog({ draftIdentity, character, saving = false, onCancel, onSave, onDelete }) {
  const cacheKey = draftIdentity || character;
  const [draft, setDraft] = useState(() => formDrafts.get(cacheKey) || createCharacterDraft(character));
  const [error, setError] = useState('');
  const customGender = draft.gender && !GENDER_OPTIONS.includes(draft.gender) ? draft.gender : '';
  const originType = draft.isOriginal === true ? 'original' : draft.isOriginal === false ? 'fanwork' : 'unmarked';

  const patch = (field, value) => setDraft((current) => { const next = { ...current, [field]: value, revision: current.revision + 1, edited: { ...current.edited, [field]: true } }; formDrafts.set(cacheKey, next); return next; });

  const submit = async () => {
    const name = String(draft.name || '').trim();
    if (!name) {
      setError('角色姓名不能为空');
      return;
    }
    if (draft.isOriginal === false && !String(draft.sourceWork || '').trim()) {
      setError('二创角色必须填写原作名称，否则无法准确联网补全');
      return;
    }
    const next = finishCharacterDraft(draft.original, draft);
    setError('');
    try { await onSave?.(next, draft.original, { id: draft.draftId, revision: draft.revision }); formDrafts.delete(cacheKey); }
    catch (error) { setError(error.message || String(error)); }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-2 sm:p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="character-edit-title" className="character-edit-dialog flex max-h-[calc(100dvh-2rem)] min-h-0 w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-vscode-panel-border bg-vscode-bg shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-vscode-panel-border px-4 py-3">
          <div>
            <div id="character-edit-title" className="text-sm font-semibold text-gray-100">编辑角色卡</div>
            <div className="mt-0.5 break-all text-[10px] text-gray-500">ID: {draft.id}</div>
          </div>
          <button type="button" onClick={() => { formDrafts.delete(cacheKey); onCancel?.(); }} disabled={saving} className="text-gray-500 hover:text-gray-200 disabled:opacity-40" aria-label="关闭角色编辑">
            <X size={18} />
          </button>
        </div>

        <div className="character-edit-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        <fieldset disabled={saving} className="m-0 min-w-0 space-y-5 border-0 p-0">
          <section className="space-y-3">
            <div className="text-xs font-semibold text-gray-300">基本资料</div>
            <div className="character-edit-grid grid gap-3">
              <Field label="角色姓名 *" value={draft.name} onChange={(value) => patch('name', value)} />
              <Field label="别名（用顿号或换行分隔）" multiline rows={2} value={draft.aliasesText} onChange={(value) => patch('aliasesText', value)} />
              <label className="block min-w-0 space-y-1">
                <span className="text-[11px] text-gray-400">性别</span>
                <select value={draft.gender || ''} onChange={(event) => patch('gender', event.target.value)} className="w-full rounded border border-vscode-panel-border bg-vscode-sidebar px-2 py-1.5 text-xs text-gray-200 outline-none focus:border-blue-500">
                  {GENDER_OPTIONS.map((value) => <option key={value || 'empty'} value={value}>{value || '-- 未填写 --'}</option>)}
                  {customGender && <option value={customGender}>{customGender}</option>}
                </select>
              </label>
              <Field label="年龄" value={draft.age} onChange={(value) => patch('age', value)} />
              <Field label="故事定位" multiline rows={2} value={draft.role} onChange={(value) => patch('role', value)} placeholder="例如：主角、对手、友方" />
              <Field label="阵营/组织" multiline rows={2} value={draft.faction} onChange={(value) => patch('faction', value)} />
              <label className="flex items-center gap-2 self-end pb-1 text-xs text-gray-300">
                <input type="checkbox" checked={draft.protagonist === true} onChange={(event) => patch('protagonist', event.target.checked)} className="accent-blue-500" />
                标记为主要角色
              </label>
            </div>
          </section>

          <section className="space-y-3 rounded border border-vscode-panel-border/70 bg-vscode-sidebar/30 p-3">
            <div>
              <div className="text-xs font-semibold text-gray-300">角色归属</div>
              <div className="mt-0.5 text-[10px] text-gray-500">这里直接决定该角色是否参与联网补全。</div>
            </div>
            <div className="flex flex-wrap gap-4 text-xs">
              <label className="flex items-center gap-1.5 text-gray-300">
                <input type="radio" name="character-origin" checked={originType === 'original'} onChange={() => patch('isOriginal', true)} />
                原创角色
              </label>
              <label className="flex items-center gap-1.5 text-gray-300">
                <input type="radio" name="character-origin" checked={originType === 'fanwork'} onChange={() => patch('isOriginal', false)} />
                二创角色
              </label>
              <label className="flex items-center gap-1.5 text-gray-500">
                <input type="radio" name="character-origin" checked={originType === 'unmarked'} onChange={() => patch('isOriginal', undefined)} />
                未确认
              </label>
            </div>
            {originType === 'fanwork' && (
              <div className="character-edit-grid grid gap-3">
                <Field label="原作名称 *" value={draft.sourceWork} onChange={(value) => patch('sourceWork', value)} placeholder="例如：蔚蓝档案" />
                <Field label="原作官方姓名" value={draft.originalName} onChange={(value) => patch('originalName', value)} placeholder="与小说内称呼相同时可留空" />
              </div>
            )}
          </section>

          <section className="space-y-3">
            <div className="text-xs font-semibold text-gray-300">人设信息</div>
            <div className="character-edit-grid character-edit-compact grid gap-3">
              <Field label="发色" value={draft.hairColor} onChange={(value) => patch('hairColor', value)} />
              <Field label="瞳色" value={draft.eyeColor} onChange={(value) => patch('eyeColor', value)} />
              <Field label="身高" value={draft.height} onChange={(value) => patch('height', value)} />
              <Field label="体型/身材" multiline rows={2} value={draft.figure} onChange={(value) => patch('figure', value)} />
            </div>
            <Field label="外貌" value={draft.appearance} onChange={(value) => patch('appearance', value)} multiline />
            <Field label="性格" value={draft.personality} onChange={(value) => patch('personality', value)} multiline />
            <Field label="背景" value={draft.background} onChange={(value) => patch('background', value)} multiline rows={4} />
            <Field label="萌点/特征" value={draft.moeTraits} onChange={(value) => patch('moeTraits', value)} multiline rows={2} />
            <Field label="代表台词" value={draft.quotes} onChange={(value) => patch('quotes', value)} multiline rows={3} />
            <Field label="剧情作用/角色弧" value={draft.storyArc} onChange={(value) => patch('storyArc', value)} multiline rows={3} />
            <Field label="完整档案/备注" value={draft.bio} onChange={(value) => patch('bio', value)} multiline rows={3} />
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-gray-300">角色关系</div>
              <button type="button" onClick={() => patch('relationshipRows', [...draft.relationshipRows, { with: '', type: '' }])} className="flex items-center gap-1 text-[10px] text-blue-400 hover:text-blue-300"><Plus size={11} />添加关系</button>
            </div>
            {draft.relationshipRows.length === 0 ? <div className="text-[10px] text-gray-600">暂无关系记录</div> : draft.relationshipRows.map((item, index) => (
              <div key={`relationship-${index}`} className="character-edit-relationship grid gap-2">
                <Field label="对方角色" value={item.with} onChange={(value) => patch('relationshipRows', draft.relationshipRows.map((row, rowIndex) => rowIndex === index ? { ...row, with: value } : row))} />
                <Field label="关系类型" multiline rows={2} value={item.type} onChange={(value) => patch('relationshipRows', draft.relationshipRows.map((row, rowIndex) => rowIndex === index ? { ...row, type: value } : row))} />
                <button type="button" onClick={() => patch('relationshipRows', draft.relationshipRows.filter((_, rowIndex) => rowIndex !== index))} className="mt-5 text-rose-500/70 hover:text-rose-400" aria-label={`删除第 ${index + 1} 条关系`}><Trash2 size={13} /></button>
              </div>
            ))}
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-gray-300">皮肤/形态</div>
              <button type="button" onClick={() => patch('skinRows', [...draft.skinRows, { name: '', outfit: '', story: '', quotes: '' }])} className="flex items-center gap-1 text-[10px] text-blue-400 hover:text-blue-300"><Plus size={11} />添加皮肤</button>
            </div>
            {draft.skinRows.length === 0 ? <div className="text-[10px] text-gray-600">暂无皮肤或特殊形态</div> : draft.skinRows.map((item, index) => (
              <div key={`skin-${index}`} className="space-y-2 rounded border border-vscode-panel-border/60 p-3">
                <div className="flex items-start gap-2">
                  <div className="character-edit-grid grid min-w-0 flex-1 gap-2">
                    <Field label="名称" value={item.name} onChange={(value) => patch('skinRows', draft.skinRows.map((row, rowIndex) => rowIndex === index ? { ...row, name: value } : row))} />
                    <Field label="服装/外观" multiline rows={2} value={item.outfit} onChange={(value) => patch('skinRows', draft.skinRows.map((row, rowIndex) => rowIndex === index ? { ...row, outfit: value } : row))} />
                    <Field label="故事背景" value={item.story} onChange={(value) => patch('skinRows', draft.skinRows.map((row, rowIndex) => rowIndex === index ? { ...row, story: value } : row))} multiline rows={2} />
                    <Field label="代表台词" value={item.quotes} onChange={(value) => patch('skinRows', draft.skinRows.map((row, rowIndex) => rowIndex === index ? { ...row, quotes: value } : row))} multiline rows={2} />
                  </div>
                  <button type="button" onClick={() => patch('skinRows', draft.skinRows.filter((_, rowIndex) => rowIndex !== index))} className="mt-5 text-rose-500/70 hover:text-rose-400" aria-label={`删除第 ${index + 1} 个皮肤`}><Trash2 size={13} /></button>
                </div>
              </div>
            ))}
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-gray-300">自定义细节</div>
              <button type="button" onClick={() => patch('attributeRows', [...draft.attributeRows, { key: '', value: '' }])} className="flex items-center gap-1 text-[10px] text-blue-400 hover:text-blue-300"><Plus size={11} />添加细节</button>
            </div>
            {draft.attributeRows.length === 0 ? <div className="text-[10px] text-gray-600">暂无自定义细节</div> : draft.attributeRows.map((item, index) => (
              <div key={`attribute-${index}`} className="character-edit-attribute grid gap-2">
                <Field label="字段名" multiline rows={2} value={item.key} onChange={(value) => patch('attributeRows', draft.attributeRows.map((row, rowIndex) => rowIndex === index ? { ...row, key: value } : row))} />
                <Field label="内容" value={item.value} onChange={(value) => patch('attributeRows', draft.attributeRows.map((row, rowIndex) => rowIndex === index ? { ...row, value } : row))} multiline rows={2} />
                <button type="button" onClick={() => patch('attributeRows', draft.attributeRows.filter((_, rowIndex) => rowIndex !== index))} className="mt-5 text-rose-500/70 hover:text-rose-400" aria-label={`删除第 ${index + 1} 个自定义细节`}><Trash2 size={13} /></button>
              </div>
            ))}
          </section>

          {error && <div className="rounded border border-rose-700/50 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">{error}</div>}
        </fieldset>
        </div>

        <div className="character-edit-footer flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-vscode-panel-border bg-vscode-bg px-4 py-3">
          <button type="button" onClick={() => onDelete?.(character)} disabled={saving} className="flex items-center gap-1 rounded border border-rose-800/60 px-3 py-1.5 text-xs text-rose-400 hover:bg-rose-950/40 disabled:opacity-40">
            <Trash2 size={12} />删除这个角色
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={() => { formDrafts.delete(cacheKey); onCancel?.(); }} disabled={saving} className="rounded border border-vscode-panel-border px-3 py-1.5 text-xs text-gray-400 hover:text-gray-200 disabled:opacity-40">取消</button>
            <button type="button" onClick={submit} disabled={saving} className="flex items-center gap-1 rounded bg-blue-700 px-3 py-1.5 text-xs text-white hover:bg-blue-600 disabled:opacity-40">
              {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
              {saving ? '保存中...' : '保存角色卡'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
