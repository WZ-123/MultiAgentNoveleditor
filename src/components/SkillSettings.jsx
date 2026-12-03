import { useEffect, useRef, useState } from 'react';
import { Download, Plus, Save, Trash2, Upload } from 'lucide-react';

export function SkillSettings() {
  const mana = window.mana;
  const [skills, setSkills] = useState([]);
  const [selected, setSelected] = useState(null);
  const [message, setMessage] = useState('');
  const editorRef = useRef(null);
  useEffect(() => { if (selected) editorRef.current?.scrollIntoView({ block: 'start' }); }, [!!selected, selected?.originalId]);
  const [busy, setBusy] = useState(false);
  const changedMessage = 'Skill 配置已保存；将在后续回合启动前同步原生运行时，同步失败会阻止启动并显示原因。';
  const perform = async (action) => {
    if (busy) return;
    setBusy(true); setMessage('');
    try { await action(); await load(); setMessage(changedMessage); }
    catch (error) { setMessage(error.message || String(error)); }
    finally { setBusy(false); }
  };
  const load = async () => setSkills(await mana.config.listSkills());
  useEffect(() => { load().catch((error) => setMessage(error.message)); }, []);
  const create = () => setSelected({ id: '', name: '', displayName: '', description: '', content: '# 新 Skill\n', enabled: true, builtIn: false });
  const save = () => perform(async () => { await mana.config.saveSkill(selected); setSelected(null); });
  const openSkill = async (skill) => {
    if (busy) return;
    setBusy(true); setMessage('');
    try {
      const current = await mana.config.getSkill(skill.id);
      if (!current) throw new Error('Skill 不存在，请重新加载');
      setSelected({ ...current, originalId: current.id, displayName: current.displayName || current.name });
    } catch (error) { setSelected(null); setMessage(error.message || String(error)); }
    finally { setBusy(false); }
  };
  const exportOne = async (skill) => {
    if (busy) return;
    setBusy(true); setMessage('');
    try {
      const bundle = await mana.config.exportSkill(skill.id);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = `${skill.id}.codex-skill.json`; link.click(); URL.revokeObjectURL(url);
    } catch (error) { setMessage(error.message || String(error)); }
    finally { setBusy(false); }
  };
  const importOne = async (event) => {
    const file = event.target.files?.[0]; if (!file) return;
    await perform(async () => { await mana.config.importSkill(JSON.parse(await file.text())); });
    event.target.value = '';
  };
  return (
    <div className="mx-auto max-w-4xl space-y-4 text-gray-200">
      <div><h2 className="text-lg font-semibold">Codex Skills</h2><p className="mt-1 text-xs text-gray-500">内置 Skill 只读；自定义 Skill 由 Codex 原生加载，不再关联 Subagent 或 DAG。</p></div>
      {message && <div role="status" className="sticky top-0 z-10 rounded border border-white/10 bg-[#252526] p-2 text-xs">{message}</div>}
      <div className="flex gap-2"><button onClick={create} disabled={busy} className="flex items-center gap-1 rounded border border-white/10 px-3 py-2 text-xs"><Plus size={13} />创建</button><label className="flex cursor-pointer items-center gap-1 rounded border border-white/10 px-3 py-2 text-xs"><Upload size={13} />导入<input type="file" accept=".json" className="hidden" onChange={importOne} /></label></div>
      <div className="grid gap-2 md:grid-cols-2">{skills.map((skill) => <div data-skill-id={skill.id} key={skill.id} className="rounded border border-white/10 bg-white/[0.03] p-3"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><div className="font-medium break-words">{skill.displayName || skill.name}</div><div className="mt-1 text-[11px] text-gray-500">{skill.builtIn ? '内置 · 只读' : skill.enabled === false ? '已禁用' : '已启用'}</div></div><div className="flex gap-1"><button disabled={busy} onClick={() => exportOne(skill)} className="rounded p-1.5 hover:bg-white/5"><Download size={13} /></button>{!skill.builtIn && <button disabled={busy} aria-label={`删除 ${skill.displayName || skill.name}`} onClick={() => perform(() => mana.config.deleteSkill(skill.id))} className="rounded p-1.5 text-rose-300 hover:bg-rose-500/10"><Trash2 size={13} /></button>}</div></div><p className="mt-2 line-clamp-2 text-xs text-gray-400">{skill.description}</p><div className="mt-3 flex items-center justify-between">{!skill.builtIn && <label className="text-[11px] text-gray-400"><input type="checkbox" disabled={busy} checked={skill.enabled !== false} onChange={(event) => { const enabled = event.target.checked; perform(() => mana.config.setSkillEnabled(skill.id, enabled)); }} className="mr-1" />启用</label>}<button disabled={busy} onClick={() => openSkill(skill)} className="ml-auto text-[11px] text-blue-300">{skill.builtIn ? '查看' : '编辑'}</button></div></div>)}</div>
      {selected && <div ref={editorRef} className="rounded border border-white/10 bg-white/[0.03] p-4"><div className="grid gap-3"><label className="text-xs text-gray-400">名称<input disabled={selected.builtIn || busy} aria-label="Skill 名称" value={selected.displayName || ''} onChange={(e) => setSelected({ ...selected, displayName: e.target.value, ...(!selected.originalId ? { id: e.target.value } : {}) })} className="mt-1 w-full rounded border border-white/10 bg-black/20 px-2 py-2 text-gray-100" /></label>{selected.originalId && <p className="text-xs text-gray-500">固定身份：{selected.originalId}（编辑名称保留此身份）</p>}<label className="text-xs text-gray-400">说明<textarea aria-label="Skill 说明" rows={2} disabled={selected.builtIn || busy} value={selected.description || ''} onChange={(e) => setSelected({ ...selected, description: e.target.value })} className="mt-1 w-full rounded border border-white/10 bg-black/20 px-2 py-2 text-gray-100" /></label><textarea aria-label="Skill 正文" disabled={selected.builtIn || busy} value={selected.content || ''} onChange={(e) => setSelected({ ...selected, content: e.target.value })} rows={14} className="w-full rounded border border-white/10 bg-black/20 p-3 font-mono text-xs" /><div className="flex justify-end gap-2"><button onClick={() => setSelected(null)} className="px-3 py-2 text-xs text-gray-400">关闭</button>{!selected.builtIn && <button onClick={save} disabled={busy} className="flex items-center gap-1 rounded bg-blue-600 px-3 py-2 text-xs text-white"><Save size={13} />保存</button>}</div></div></div>}
    </div>
  );
}
