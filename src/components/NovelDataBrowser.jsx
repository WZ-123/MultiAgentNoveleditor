import { styleBody } from '../domain/styleEnvelope.mjs';
import { useEffect, useState } from 'react';
import { User, Globe, Book, Pen, Calendar, ChevronRight, ChevronDown, Package } from 'lucide-react';


async function readSection(novel, id, key) {
  if (key === 'outline') return (await novel.readOutline(id, { level: 'master' })).text;
  if (key === 'style') {
    const text = await novel.readStyleMemory(id);
    return typeof text === 'string' ? styleBody(text) : String(text ?? '');
  }
  if (key === 'world') {
    const world = await novel.readWorld(id);
    return world && typeof world === 'object' ? world : { lore: '', places: [] };
  }
  const list = { characters: 'listCharacters', assets: 'listAssets', timeline: 'listTimeline' };
  const items = await novel[list[key]](id);
  return Array.isArray(items) ? items : [];
}

/**
 * Browses the active novel's characters, world, timeline, outline, and style.
 * Displayed in the sidebar below the chapter tree.
 */
export function NovelDataBrowser({ activeNovel, onOpenTab }) {
  const mana = typeof window !== 'undefined' ? window.mana : null;
  const [openSection, setOpenSection] = useState(null);
  const [sectionData, setSectionData] = useState({});
  const novelId = activeNovel?.id;

  useEffect(() => mana?.novel?.onDataChanged?.(({ novelId: id, sections }) => {
    if (id !== novelId) return;
    setSectionData(prev => {
      const next = { ...prev };
      // Each invalidation supersedes even an unfinished read of the same section.
      for (const key of sections) next[key] = { pending: true };
      return next;
    });
  }), [mana, novelId]);

  const current = sectionData[openSection];
  const loading = openSection && (current === undefined || current?.pending);
  useEffect(() => {
    if (!loading || !mana?.novel || !novelId) return;
    let cancelled = false;
    const finish = entry => {
      if (cancelled) return;
      setSectionData(prev => prev[openSection] === current ? { ...prev, [openSection]: entry } : prev);
    };
    readSection(mana.novel, novelId, openSection).then(data => finish({ data }), err => {
      if (openSection === 'style') finish({ data: '(无文风记录)' });
      else finish({ error: err.message || String(err) });
    });
    return () => { cancelled = true; };
  }, [mana, novelId, openSection, current, loading]);

  if (!activeNovel?.id) {
    return (
      <div className="px-2 py-2 text-[11px] text-gray-600 border-t border-vscode-panel-border">
        未打开小说项目
      </div>
    );
  }

  const sections = [
    { key: 'characters', icon: User, label: '角色卡', countKey: 'characters' },
    { key: 'assets', icon: Package, label: '资产/物品', countKey: 'assets' },
    { key: 'world', icon: Globe, label: '世界观' },
    { key: 'timeline', icon: Calendar, label: '时间线', countKey: 'timeline' },
    { key: 'outline', icon: Book, label: '大纲' },
    { key: 'style', icon: Pen, label: '文风' },
  ];

  const renderContent = (key) => {
    const { data, error } = current || {};
    const s = (v) => (v && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));

    if (loading) return <div className="px-4 py-1 text-[10px] text-blue-400">加载中…</div>;
    if (error) return <div role="alert" className="px-4 py-1 text-[10px] text-rose-400">{error}</div>;
    if (!data) return null;

    if (key === 'characters') {
      if (!Array.isArray(data) || !data.length) return <div className="px-4 py-1 text-[10px] text-gray-600">暂无角色</div>;
      return (
        <div className="px-4 pb-1 max-h-48 overflow-y-auto">
          {data.map((ch, i) => (
            <div key={ch.id || i} data-character-preview={ch.id || i} className="character-card-text min-w-0 py-1 text-[11px] border-b border-vscode-panel-border/30 last:border-0">
              <span className="text-gray-200">{s(ch.name || ch.id || '?')}</span>
              {ch.role && <span className="text-gray-500 ml-1 text-[10px]">— {s(ch.role)}</span>}
              {ch.gender && <span className="text-gray-600 ml-1 text-[10px]">({s(ch.gender)})</span>}
              {ch.personality && <div className="text-gray-500 text-[10px] whitespace-pre-wrap">{s(ch.personality)}</div>}
            </div>
          ))}
        </div>
      );
    }

    if (key === 'world') {
      if (!data.lore) return <div className="px-4 py-1 text-[10px] text-gray-600">暂无世界观</div>;
      return (
        <div className="px-4 pb-1 max-h-48 overflow-y-auto">
          <div className="text-[10px] text-gray-500 whitespace-pre-wrap line-clamp-8 leading-relaxed">{s(data.lore)}</div>
          {data.places?.length > 0 && (
            <div className="mt-1 text-[10px] text-gray-600">地点: {data.places.map((p) => s(p.name)).join('、')}</div>
          )}
        </div>
      );
    }

    if (key === 'assets') {
      if (!Array.isArray(data) || !data.length) return <div className="px-4 py-1 text-[10px] text-gray-600">暂无资产</div>;
      return (
        <div className="px-4 pb-1 max-h-48 overflow-y-auto">
          {data.map((asset, i) => {
            const holders = (Array.isArray(asset.grantedTo) ? asset.grantedTo : [])
              .filter((entry) => entry && entry.revoked !== true && entry.charId)
              .map((entry) => entry.charId);
            return (
              <div key={asset.id || i} className="py-0.5 text-[11px] border-b border-vscode-panel-border/30 last:border-0">
                <span className="text-gray-200">{s(asset.name || asset.id || '?')}</span>
                {asset.type && <span className="text-gray-500 ml-1 text-[10px]">— {s(asset.type)}</span>}
                {holders.length > 0 && <div className="text-gray-500 text-[10px] truncate">持有人: {holders.join('、')}</div>}
              </div>
            );
          })}
        </div>
      );
    }

    if (key === 'timeline') {
      if (!Array.isArray(data) || !data.length) return <div className="px-4 py-1 text-[10px] text-gray-600">暂无事件</div>;
      return (
        <div className="px-4 pb-1 max-h-48 overflow-y-auto">
          {data.map((ev, i) => (
            <div key={ev.id || i} className="py-0.5 text-[10px] border-b border-vscode-panel-border/30 last:border-0">
              <span className="text-gray-400">{s(ev.when || ev.timestamp || ev.title || '?')}</span>
              <span className="text-gray-500 ml-1">{s(ev.description || ev.event || ev.title || '').slice(0, 100)}</span>
            </div>
          ))}
        </div>
      );
    }

    if (key === 'outline') {
      const isHierarchical = typeof data === 'string' && data.startsWith('# 总大纲');
      const truncate = (str) => str && typeof str === 'string' ? str.slice(0, 300) : '';
      return (
        <div className="px-4 pb-1 max-h-48 overflow-y-auto">
          {isHierarchical ? (
            <div className="text-[10px] text-gray-400">
              <div className="text-gray-500 mb-1">层级大纲（含卷/节/章结构）</div>
              <div className="whitespace-pre-wrap line-clamp-7 leading-relaxed">{truncate(data)}</div>
            </div>
          ) : (
            <div className="text-[10px] text-gray-500 whitespace-pre-wrap line-clamp-8 leading-relaxed">{s(data)}</div>
          )}
        </div>
      );
    }

    if (key === 'style') {
      return (
        <div className="px-4 pb-1 max-h-48 overflow-y-auto">
          <div className="text-[10px] text-gray-500 whitespace-pre-wrap line-clamp-6 leading-relaxed">{s(data)}</div>
        </div>
      );
    }
  };

  return (
    <div className="text-xs border-t border-vscode-panel-border mt-1">
      <div className="px-2 py-1 text-gray-500 font-bold text-[10px] uppercase tracking-wider">
        小说数据
      </div>
      {sections.map(({ key, icon: Icon, label, countKey }) => {
        const isOpen = openSection === key;
        const count = countKey ? sectionData[countKey]?.data?.length : undefined;
        return (
          <div key={key}>
            <div className="flex items-center gap-0">
              <button
                type="button"
                onClick={() => {
                  if (sectionData[key]?.error) setSectionData(prev => ({ ...prev, [key]: undefined }));
                  setOpenSection(isOpen ? null : key);
                }}
                className="flex items-center gap-1 px-1 py-1 text-left text-gray-400 hover:text-gray-200 hover:bg-vscode-active-item/50 flex-1 min-w-0"
              >
                {isOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                <Icon size={12} />
                <span className="text-[11px] flex-1">{label}</span>
                {count !== undefined && <span className="text-[10px] text-gray-600">{count}</span>}
                {isOpen && loading && <span className="text-[10px] text-blue-400">…</span>}
              </button>
              <button
                type="button"
                onClick={() => { if (onOpenTab) onOpenTab(key); }}
                className="px-1.5 py-1 text-gray-500 hover:text-gray-200 hover:bg-vscode-active-item/50 text-[10px] shrink-0"
                title={`在编辑器中打开${label}`}
              >
                打开
              </button>
            </div>
            {isOpen && renderContent(key)}
          </div>
        );
      })}
    </div>
  );
}
