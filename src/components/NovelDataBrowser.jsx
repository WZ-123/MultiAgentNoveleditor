import { styleBody } from '../domain/styleEnvelope.mjs';
import { committedSections } from './chatRunState.mjs';
import { useCallback, useEffect, useRef, useState } from 'react';
import { User, Globe, Book, Pen, Calendar, ChevronRight, ChevronDown, Package } from 'lucide-react';


/**
 * Browses the active novel's characters, world, timeline, outline, and style.
 * Displayed in the sidebar below the chapter tree.
 */
export function NovelDataBrowser({ activeNovel, onOpenTab }) {
  const mana = typeof window !== 'undefined' ? window.mana : null;
  const [openSection, setOpenSection] = useState(null);
  const [sectionData, setSectionData] = useState({});
  const [loading, setLoading] = useState({});
  const outlineRead = useRef(0);

  const loadSectionData = useCallback(async (key) => {
    if (!mana?.novel || !activeNovel?.id) return;
    setLoading((prev) => ({ ...prev, [key]: true }));
    try {
      const nid = activeNovel.id;
      if (key === 'characters') {
        const chars = await mana.novel.listCharacters(nid);
        setSectionData((prev) => ({ ...prev, characters: Array.isArray(chars) ? chars : [] }));
      } else if (key === 'assets') {
        const assets = await mana.novel.listAssets(nid);
        setSectionData((prev) => ({ ...prev, assets: Array.isArray(assets) ? assets : [] }));
      } else if (key === 'world') {
        const w = await mana.novel.readWorld(nid);
        setSectionData((prev) => ({ ...prev, world: w && typeof w === 'object' ? w : { lore: '', places: [] } }));
      } else if (key === 'timeline') {
        const evts = await mana.novel.listTimeline(nid);
        setSectionData((prev) => ({ ...prev, timeline: Array.isArray(evts) ? evts : [] }));
      } else if (key === 'outline') {
        const request = ++outlineRead.current;
        try {
          const { text } = await mana.novel.readOutline(nid, { level: 'master' });
          if (request !== outlineRead.current) return;
          setSectionData(prev => ({ ...prev, outline: text }));
        } catch (err) {
          if (request !== outlineRead.current) return;
          setSectionData(prev => ({ ...prev, outline: { error: err.message || String(err) } }));
        }
      } else if (key === 'style') {
        let text = '';
        try { text = await mana.novel.readStyleMemory(nid); } catch { text = '(无文风记录)'; }
        setSectionData((prev) => ({ ...prev, style: typeof text === 'string' ? styleBody(text) : String(text ?? '') }));
      }
    } catch (err) {
      console.error(`[NovelDataBrowser] load ${key} failed:`, err);
    }
    setLoading((prev) => ({ ...prev, [key]: false }));
  }, [mana, activeNovel]);

  const loadSection = useCallback(async (key) => {
    if (!mana?.novel || !activeNovel?.id) return;
    if (openSection === key) { setOpenSection(null); return; }
    setOpenSection(key);
    if (sectionData[key] && !sectionData[key].error) return; // already loaded
    await loadSectionData(key);
  }, [mana, activeNovel, openSection, sectionData, loadSectionData]);

  useEffect(() => {
    if (!mana?.codex?.onEvent) return undefined;
    const off = mana.codex.onEvent((payload) => {
      if (payload?.novelId !== activeNovel?.id) return;
      const sectionsToRefresh = committedSections(payload.committedResources);
      if (!sectionsToRefresh.length) return;
      if (sectionsToRefresh.includes('outline')) outlineRead.current++;
      setSectionData((prev) => {
        const next = { ...prev };
        for (const key of sectionsToRefresh) delete next[key];
        return next;
      });
      if (openSection && sectionsToRefresh.includes(openSection)) {
        loadSectionData(openSection);
      }
    });
    return () => { try { off(); } catch { /* ignore */ } };
  }, [mana, activeNovel?.id, openSection, loadSectionData]);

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
    const data = sectionData[key];
    const isLoading = loading[key];
    const s = (v) => (v && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));

    if (isLoading) return <div className="px-4 py-1 text-[10px] text-blue-400">加载中…</div>;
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
      if (data.error) return <div role="alert" className="px-4 py-1 text-[10px] text-rose-400">{data.error}</div>;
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
        const count = countKey ? sectionData[countKey]?.length : undefined;
        return (
          <div key={key}>
            <div className="flex items-center gap-0">
              <button
                type="button"
                onClick={() => loadSection(key)}
                className="flex items-center gap-1 px-1 py-1 text-left text-gray-400 hover:text-gray-200 hover:bg-vscode-active-item/50 flex-1 min-w-0"
              >
                {isOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                <Icon size={12} />
                <span className="text-[11px] flex-1">{label}</span>
                {count !== undefined && <span className="text-[10px] text-gray-600">{count}</span>}
                {loading[key] && <span className="text-[10px] text-blue-400">…</span>}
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
