import { styleBody } from './domain/styleEnvelope.mjs';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Settings, Search, MessageSquare, Cpu } from 'lucide-react';
import { FeedbackDialog } from '@/components/FeedbackDialog.jsx';
import { WorkspaceSwitcher } from '@/components/WorkspaceSwitcher.jsx';
import { RuntimeStatusIndicator } from '@/components/RuntimeStatusIndicator.jsx';
import { saveNovelTree } from '@/services/chapterStore.js';
import { AiChatPanel } from '@/components/AiChatPanel.jsx';
import { ChapterEditor } from '@/components/ChapterEditor.jsx';
import { serializeNovelStructure, restoreNovelStructure, chapterLocationMetadata } from '@/components/novelStructure.mjs';
import { createChapterSaveQueue } from '@/components/chapterSaveQueue.mjs';
import { mergeChapterIntoNovelTree } from '@/components/chapterTreeSync.mjs';
import { countMeaningfulCharacters } from '@/domain/text.js';
import { collectPreferredTextMatches } from '@/domain/textMatch.mjs';
import { useI18n } from '@/i18n/LanguageContext.jsx';
import DiffMatchPatch from 'diff-match-patch';

const lazyNamed = (loader, name) => React.lazy(() => loader().then((module) => ({ default: module[name] })));
const AppSettingsPanel = lazyNamed(() => import('@/components/AppSettingsPanel.jsx'), 'AppSettingsPanel');
const ProviderSettingsPanel = lazyNamed(() => import('@/components/ProviderSettingsPanel.jsx'), 'ProviderSettingsPanel');
const LanguageSettings = lazyNamed(() => import('@/components/LanguageSettings.jsx'), 'LanguageSettings');
const StorageSettings = lazyNamed(() => import('@/components/StorageSettings.jsx'), 'StorageSettings');
const SearchSettings = lazyNamed(() => import('@/components/SearchSettings.jsx'), 'SearchSettings');
const SkillSettings = lazyNamed(() => import('@/components/SkillSettings.jsx'), 'SkillSettings');
const LanRemoteSettings = lazyNamed(() => import('@/components/LanRemoteSettings.jsx'), 'LanRemoteSettings');
const OfflineSyncDialog = lazyNamed(() => import('@/components/OfflineSyncDialog.jsx'), 'OfflineSyncDialog');
const ImportNovelPanel = lazyNamed(() => import('@/components/ImportNovelPanel.jsx'), 'ImportNovelPanel');
const ImportMergePanel = lazyNamed(() => import('@/components/ImportMergePanel.jsx'), 'ImportMergePanel');
const SearchPanel = lazyNamed(() => import('@/components/SearchPanel.jsx'), 'SearchPanel');
const NovelDataBrowser = lazyNamed(() => import('@/components/NovelDataBrowser.jsx'), 'NovelDataBrowser');
const DataTabContent = lazyNamed(() => import('@/components/DataTabContent.jsx'), 'DataTabContent');

const TAB_PREFIX = 'chapter:';
const SETTINGS_PREFIX = 'settings:';
const DATA_PREFIX = 'data:'; // character, world, outline, timeline, style
const DEFAULT_RIGHT_PANEL_WIDTH = 480;
const MIN_RIGHT_PANEL_WIDTH = 320;
const MAX_RIGHT_PANEL_WIDTH = 720;
const MIN_EDITOR_WIDTH = 480;
const DRAWER_ENTER_WIDTH = 840;
const DRAWER_EXIT_WIDTH = 880;
const FIXED_LEFT_CHROME_WIDTH = 48 + 256;
const RIGHT_PANEL_WIDTH_STORAGE_KEY = 'mana-right-panel-width-v1';
const EDITOR_CONTEXT_MENU_WIDTH = 220;
const diffMatchPatch = new DiffMatchPatch();
const makeId = (prefix) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function editorDeAiReferenceSamples(content, range, maxSamples = 4) {
  const text = String(content || '').replace(/\r\n/gu, '\n');
  const start = Number.isFinite(Number(range?.start)) ? Number(range.start) : -1;
  const end = Number.isFinite(Number(range?.end)) ? Number(range.end) : start;
  if (!text || start < 0 || end < start) return [];
  const toParagraphs = (value) => value.split(/\n\s*\n/gu)
    .map((item) => item.trim())
    .filter((item) => item.length >= 12 && !/^#{1,6}\s/u.test(item));
  const before = toParagraphs(text.slice(0, start)).slice(-2);
  const after = toParagraphs(text.slice(end)).slice(0, 2);
  return [...before, ...after].filter((item, index, list) => list.indexOf(item) === index).slice(0, maxSamples);
}

function editorDeAiCharacterVoices(characters, contextText, maxCharacters = 5) {
  const haystack = String(contextText || '').normalize('NFKC').toLocaleLowerCase('zh-CN');
  return (Array.isArray(characters) ? characters : []).filter((character) => {
    const names = [character?.name, ...(Array.isArray(character?.aliases) ? character.aliases : [])]
      .map((item) => String(item || '').normalize('NFKC').trim().toLocaleLowerCase('zh-CN'))
      .filter((item) => item.length >= 2);
    return names.some((name) => haystack.includes(name));
  }).slice(0, maxCharacters).map((character) => ({
    name: character.name || character.id || '',
    personality: String(character.personality || '').slice(0, 500),
    speechStyle: String(character.speechStyle || character.attributes?.语言特点 || '').slice(0, 500),
    quotes: String(character.quotes || '').slice(0, 500),
  })).filter((item) => item.name && (item.personality || item.speechStyle || item.quotes));
}

const EDITOR_AI_ACTIONS = {
  rewrite: {
    label: 'AI 重写选中段落',
    requiresSelection: true,
    mode: 'replace',
    instruction: '重写选中文本：保持事实、人物关系和剧情推进不变，提升小说正文的自然度、节奏和画面感。避免 AI 八股句式、空泛总结和解释型旁白。只输出改写后的正文，不要解释。',
  },
  expand: {
    label: '扩写选中文本',
    requiresSelection: true,
    mode: 'replace',
    instruction: '扩写选中文本：保留原有剧情含义，把场面、动作、感官细节或人物反应写得更充分，篇幅约为原文 1.5 到 2 倍。不要新增会改变后续剧情的大事件。只输出扩写后的正文，不要解释。',
  },
  shorten: {
    label: '缩写选中文本',
    requiresSelection: true,
    mode: 'replace',
    instruction: '缩写选中文本：保留必要信息、情绪和剧情功能，删去重复解释、空泛修饰和拖慢节奏的句子，篇幅约为原文 50% 到 70%。只输出缩写后的正文，不要解释。',
  },
  deAi: {
    label: '去 AI 味润色',
    requiresSelection: true,
    mode: 'replace',
    instruction: '只对选中文本做最小必要的去 AI 味修改。删除或压缩「不是……而是……」「那是一种……」「仿佛……」「空气中弥漫着……」等机械模板，但不要新增原文没有的动作、对白、景物、感官、心理、比喻或情绪解释；保留原有短句、停顿、留白、粗粝感和不规则节奏，不强求优美或圆润。若没有明确问题，原样输出。只输出处理后的正文，不要解释。',
  },
  strongerScene: {
    label: '增强现场感',
    requiresSelection: true,
    mode: 'replace',
    instruction: '改写选中文本：增强现场感和可读性，优先加入角色动作、视线、对白、环境反馈和节奏变化；不要写成设定说明或作者总结。只输出改写后的正文，不要解释。',
  },
  continue: {
    label: '在光标处续写',
    requiresSelection: false,
    mode: 'insert',
    instruction: '在光标处续写小说正文：承接前文语气、人物状态和当前场景，写一到三段自然衔接的内容。不要重复光标前已有文字，不要解释，只输出要插入的续写正文。',
  },
};

const EDITOR_AI_SYSTEM_PROMPT = '你是中文小说正文编辑助手。输出必须是可直接粘贴进正文的简体中文小说内容；标点使用全角中文标点（，。！？：；、“”‘’（）《》——）；不要输出标题、列表、解释、前后缀说明或 Markdown 围栏。';

function clampRightPanelWidth(width, workspaceWidth = null) {
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const availableWidth = Math.max(0, Number.isFinite(workspaceWidth) ? workspaceWidth : viewportWidth - FIXED_LEFT_CHROME_WIDTH);
  const minWidth = Math.min(MIN_RIGHT_PANEL_WIDTH, availableWidth || MIN_RIGHT_PANEL_WIDTH);
  const maxWidth = Math.max(minWidth, Math.min(MAX_RIGHT_PANEL_WIDTH, Math.max(minWidth, availableWidth - MIN_EDITOR_WIDTH)));
  return Math.min(Math.max(width, minWidth), maxWidth);
}

function readInitialRightPanelWidth() {
  if (typeof window === 'undefined') return DEFAULT_RIGHT_PANEL_WIDTH;
  try {
    const rawWidth = window.localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY);
    const parsedWidth = Number.parseInt(rawWidth || '', 10);
    if (Number.isFinite(parsedWidth)) {
      return clampRightPanelWidth(parsedWidth);
    }
  } catch {
    /* ignore storage read failures */
  }
  return clampRightPanelWidth(DEFAULT_RIGHT_PANEL_WIDTH);
}

function extractChapterHeadingTitle(content) {
  const match = String(content || '').match(/^#\s+(.+?)\s*$/m);
  return match ? match[1].trim() : '';
}

function resolveChapterTitle({ metadataTitle, content, fallbackTitle } = {}) {
  const explicitTitle = String(metadataTitle || '').trim();
  if (explicitTitle) return explicitTitle;
  const headingTitle = extractChapterHeadingTitle(content);
  if (headingTitle) return headingTitle;
  return String(fallbackTitle || '').trim();
}

function getChapterSaveTitle(chapter, content) {
  return resolveChapterTitle({
    content,
    fallbackTitle: chapter?._title || '',
  });
}

function parseMarkdownOutline(content) {
  if (!content) return [];
  const lines = content.split('\n');
  const headings = [];
  for (const line of lines) {
    const match = line.match(/^(#{1,6})\s+(.+)$/);
    if (match) {
      headings.push({
        level: match[1].length,
        text: match[2].trim(),
      });
    }
  }
  return headings;
}

function getChapterWordCount(content) {
  return countMeaningfulCharacters(content);
}

function App() {
  const { t } = useI18n();
  const [activeSidebarItem, setActiveSidebarItem] = useState('explorer');
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [rightPanelWidth, setRightPanelWidth] = useState(() => readInitialRightPanelWidth());
  const [rightPanelDrawer, setRightPanelDrawer] = useState(false);
  const [novel, setNovel] = useState({ volumes: [] });
  const [openChapterIds, setOpenChapterIds] = useState([]);
  const [openSettingsIds, setOpenSettingsIds] = useState([]);
  const [activeEditorTab, setActiveEditorTab] = useState('');
  const [dataFocus, setDataFocus] = useState(null);
  const [deletingStructure, setDeletingStructure] = useState(false);
  const [saveConflict, setSaveConflict] = useState(null);
  const structureDeletionRef = useRef(null);

  // ---- Online/offline & sync dialog ----
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [showSyncDialog, setShowSyncDialog] = useState(false);
  const [syncNovelId, setSyncNovelId] = useState(null);

  // ---- Import novel panel ----
  const [showImportPanel, setShowImportPanel] = useState(false);
  const [initialChapterScan, setInitialChapterScan] = useState(null);
  const [preparingChapterScan, setPreparingChapterScan] = useState(false);
  const preparingChapterScanRef = useRef(false);
  const [existingNovels, setExistingNovels] = useState([]);
  const [mergePanel, setMergePanel] = useState(null);
  const [activeNovelId, setActiveNovelId] = useState('');
  const currentProjectRef = useRef(activeNovelId);
  const currentNovelRef = useRef(novel);
  const chapterSaveQueueRef = useRef(createChapterSaveQueue());
  const chapterSaveTimersRef = useRef(new Map());
  const inFlightChapterSavesRef = useRef(new Map());
  const structureSaveQueuesRef = useRef(new Map());
  const flushProjectSavesRef = useRef(async () => {});
  const treeRefreshVersionRef = useRef(0);
  const treeRefreshPendingRef = useRef(null);
  const chapterRefreshVersionsRef = useRef(new Map());
  const deletedChapterDraftsRef = useRef(new Map());
  const editorNavigationVersionRef = useRef(0);
  const activateEditorTab = (tabId) => {
    ++editorNavigationVersionRef.current;
    setPendingEditorJump(null);
    setActiveEditorTab(tabId);
  };
  const activeRefreshVersionRef = useRef(0);
  currentProjectRef.current = activeNovelId;
  currentNovelRef.current = novel;
  const [saveStatus, setSaveStatus] = useState(null); // null | 'saving' | 'saved' | 'save-failed'
  const [saveToast, setSaveToast] = useState(null); // { type: 'success' | 'warning' | 'error', message: string } | null
  const hasInitializedActiveNovelRef = useRef(false);

  const resetNovelUiState = useCallback((clearCache = false) => {
    setNovel({ volumes: [] });
    setOpenChapterIds([]);
    setOpenSettingsIds([]);
    activateEditorTab('');
    if (clearCache) {
      try { localStorage.removeItem('mana-chapters-v1'); } catch { /* ignore */ }
    }
  }, []);

  const applySavedChapterSnapshot = useCallback((chapterId, snapshot, options = {}) => {
    if (!chapterId || !snapshot) return;
    const { content, expectedContent = content, novelId, isContentLoaded, isDirty = false } = options;
    if (novelId && currentProjectRef.current !== novelId) return;
    const reconcile = (currentNovel) => {
      if (novelId && currentProjectRef.current !== novelId) return currentNovel;
      return ({
        ...currentNovel,
        volumes: currentNovel.volumes.map((volume) => ({
          ...volume,
          sections: volume.sections.map((section) => ({
            ...section,
            chapters: section.chapters.map((chapter) => {
              if (chapter.id !== chapterId) return chapter;
              const next = {
                ...chapter,
                isDirty,
                generation: snapshot.generation ?? chapter.generation ?? 'initial',
                _title: snapshot.title || '',
                displayName: snapshot.displayName || chapter.displayName || chapter.fileName,
                volume: snapshot.volume ?? chapter.volume ?? null,
                section: snapshot.section ?? chapter.section ?? null,
              };
              if (typeof content === 'string') {
                // A save acknowledges the submitted draft, not any later typing.
                if (chapter.content === expectedContent) next.content = content;
                next.lastSavedContent = content;
                next.isDirty = next.content !== content;
              }
              if (typeof isContentLoaded === 'boolean') next.isContentLoaded = isContentLoaded;
              return next;
            }),
          })),
        })),
      });
    };
    currentNovelRef.current = reconcile(currentNovelRef.current);
    setNovel(reconcile);
  }, []);

  const refreshAllChapterDisplayNames = useCallback(async (novelId, baseNovel) => {
    const sourceNovel = baseNovel || novel;
    const chapters = [];
    sourceNovel.volumes.forEach((volume) => {
      volume.sections.forEach((section) => {
        section.chapters.forEach((chapter) => {
          chapters.push(chapter);
        });
      });
    });
    if (!novelId || !window.mana?.novel?.computeChapterDisplayName || chapters.length === 0) return;

    const sortedChapters = [...chapters].sort((a, b) => (a.fileName || '').localeCompare(b.fileName || ''));
    const displayNames = await Promise.all(sortedChapters.map((chapter, index) =>
      window.mana.novel.computeChapterDisplayName(novelId, index + 1, chapter._title || '')
    ));
    const byId = new Map(sortedChapters.map((chapter, index) => [chapter.id, displayNames[index] || chapter.displayName || chapter.fileName]));

    setNovel((currentNovel) => ({
      ...currentNovel,
      volumes: currentNovel.volumes.map((volume) => ({
        ...volume,
        sections: volume.sections.map((section) => ({
          ...section,
          chapters: section.chapters.map((chapter) => ({
            ...chapter,
            displayName: byId.get(chapter.id) || chapter.displayName || chapter.fileName,
          })),
        })),
      })),
    }));
  }, [novel]);

  const retainDeletedChapterDraft = (novelId, chapter) => {
    const key = JSON.stringify([novelId, chapter.fileName]);
    clearTimeout(chapterSaveTimersRef.current.get(key));
    chapterSaveTimersRef.current.delete(key);
    if (!chapter.isDirty) return;
    const conflict = { novelId, chapterId: chapter.id, name: chapter.fileName, deleted: true,
      localContent: chapter.content || '', diskContent: '', baseContent: chapter.lastSavedContent || '',
      message: '该章节已被删除。草稿已保留，自动保存已停止；可复制、放弃或明确恢复为未分组章节。' };
    deletedChapterDraftsRef.current.set(key, conflict);
    setSaveConflict(current => !current || current.chapterId === chapter.id ? conflict : current);
  };


  const removeMissingChapter = (novelId, fileName, invalidateTree = true) => {
    if (currentProjectRef.current !== novelId) return;
    if (invalidateTree) ++treeRefreshVersionRef.current;
    const old = currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(section => section.chapters)).find(ch => ch.fileName === fileName);
    if (old) retainDeletedChapterDraft(novelId, old);
    const next = { ...currentNovelRef.current, volumes: currentNovelRef.current.volumes.map(v => ({ ...v,
      sections: v.sections.map(section => ({ ...section, chapters: section.chapters.filter(ch => ch.fileName !== fileName) })) })) };
    currentNovelRef.current = next;
    setNovel(next);
    if (old) removeDeletedChapterIdsFromTabs([old.id]);
  };

  // Sync the novel tree (volumes/sections/chapters) from the project directory on disk
  function syncNovelTreeFromDisk(novelEntry) {
    const pending = readNovelTreeFromDisk(novelEntry);
    treeRefreshPendingRef.current = pending;
    return pending;
  }

  async function readNovelTreeFromDisk(novelEntry) {
    if (!novelEntry?.dir || !window.mana) return false;
    const refreshVersion = ++treeRefreshVersionRef.current;
    const chapterVersions = new Map(chapterRefreshVersionsRef.current);
    try {
      // A refresh started during local creation must read the persisted file and
      // membership together, rather than diagnose that pending node as deleted.
      await chapterSaveQueueRef.current.drain(novelEntry.id);
      await structureSaveQueuesRef.current.get(novelEntry.id);
      const chapterMetaEntries = await window.mana.novel.listChapterMetas(novelEntry.id);

      const chapters = (chapterMetaEntries || [])
        .filter(Boolean)
        .sort((a, b) => a.fileName.localeCompare(b.fileName))
        .map((chapterMeta, index) => {
          return {
            id: `ch-${chapterMeta.fileName}-${Date.now()}-${index}`,
            fileName: chapterMeta.fileName,
            generation: chapterMeta.generation || 'initial',
            content: '',
            lastSavedContent: '',
            isContentLoaded: false,
            isDirty: false,
            _title: resolveChapterTitle({ metadataTitle: chapterMeta.title }),
            displayName: chapterMeta.displayName || chapterMeta.fileName,
            volume: chapterMeta.volume,
            section: chapterMeta.section,
          };
        });
      const loadedNames = new Set(currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(s => s.chapters)).filter(ch => ch.isContentLoaded).map(ch => ch.fileName));
      const loadedContent = new Map(await Promise.all(chapters.filter(ch => loadedNames.has(ch.fileName)).map(async ch => [ch.fileName, await window.mana.novel.readChapter(novelEntry.id, ch.fileName)])));

      // Compute correct display names immediately (listChapterMetas doesn't
      // include displayName, so we'd otherwise show raw filenames until
      // refreshAllChapterDisplayNames runs).
      if (chapters.length > 0 && window.mana?.novel?.computeChapterDisplayName) {
        const sorted = [...chapters].sort((a, b) => (a.fileName || '').localeCompare(b.fileName || ''));
        const displayNames = await Promise.all(sorted.map((ch, i) =>
          window.mana.novel.computeChapterDisplayName(novelEntry.id, i + 1, ch._title || '')
        ));
        const byId = new Map(sorted.map((ch, i) => [ch.id, displayNames[i] || ch.displayName]));
        for (const ch of chapters) {
          const dn = byId.get(ch.id);
          if (dn) ch.displayName = dn;
        }
      }

      {
        // Restore volume/section structure even when the project is empty.
        let structure = null;
        try {
          if (novelEntry?.dir) {
            const raw = await window.mana.fs.readFile(novelEntry.dir + '/novel.json', 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed?.structure?.volumes) structure = parsed.structure;
          }
        } catch {}
        const volumes = restoreNovelStructure(structure, chapters);
        if (currentProjectRef.current !== novelEntry.id || refreshVersion !== treeRefreshVersionRef.current) return false;
        {
          const previous = currentNovelRef.current;
          const existing = new Map(previous.volumes.flatMap(v => v.sections.flatMap(section => section.chapters)).map(ch => [ch.fileName, ch]));
          const dirty = new Map([...existing].filter(([, ch]) => ch.isDirty));
          const present = new Set();
          const next = volumes.map(v => ({ ...v, sections: v.sections.map(section => ({ ...section, chapters: section.chapters.map(ch => {
            present.add(ch.fileName);
            const old = existing.get(ch.fileName);
            if (old?.isDirty || (old && chapterVersions.get(JSON.stringify([novelEntry.id, ch.fileName])) !== chapterRefreshVersionsRef.current.get(JSON.stringify([novelEntry.id, ch.fileName])))) return old;
            if (!old) return ch;
            const content = loadedContent.has(ch.fileName) ? loadedContent.get(ch.fileName) : old.content;
            return { ...ch, id: old.id, content, lastSavedContent: content, isContentLoaded: loadedContent.has(ch.fileName) || old.isContentLoaded };
          }) })) }));
          for (const [fileName, chapter] of dirty) if (!present.has(fileName)) retainDeletedChapterDraft(novelEntry.id, chapter);
          const removedIds = [...existing].filter(([fileName]) => !present.has(fileName)).map(([, ch]) => ch.id);
          currentNovelRef.current = { volumes: next };
          setNovel(currentNovelRef.current);
          if (removedIds.length) removeDeletedChapterIdsFromTabs(removedIds);
        }
      }
      return true;
    } catch (err) {
      console.error('[App] syncNovelTree failed:', err);
      return false;
    }
  }

  const refreshActiveNovelState = useCallback(async (novelEntry, options = {}) => {
    if (!window.mana?.novel?.active) return null;
    const requestVersion = ++activeRefreshVersionRef.current;
    try {
      const activeEntry = novelEntry === undefined
        ? await window.mana.novel.active()
        : novelEntry;
      if (requestVersion !== activeRefreshVersionRef.current) return null;
      const nextId = activeEntry?.id || '';
      if (nextId === currentProjectRef.current && !options.forceReload) {
        return activeEntry || null;
      }

      if (nextId !== currentProjectRef.current) {
        // Do not discard a project draft while its debounce/write is pending.
        await flushProjectSavesRef.current();
        if (requestVersion !== activeRefreshVersionRef.current) return null;
      }
      const projectChanged = nextId !== currentProjectRef.current;
      currentProjectRef.current = nextId;
      setActiveNovelId(nextId);
      if (!nextId) {
        resetNovelUiState(true);
        return null;
      }

      // An import callback may retain the previous render's project ID. Compare
      // the current identity so a second refresh cannot close newly opened tabs.
      if (projectChanged || options.resetUi) {
        resetNovelUiState(false);
      }
      await syncNovelTreeFromDisk(activeEntry);
      return activeEntry;
    } catch (err) {
      setSaveStatus('save-failed');
      setSaveToast({ type: 'error', message: `切换项目失败，当前草稿已保留：${err?.message || String(err)}` });
      console.error('[App] refresh active novel failed', err);
      return null;
    }
  }, [resetNovelUiState]);

  // Detect active novel once on startup/login. Subsequent changes are pushed
  // explicitly by create/open/close/import flows instead of polling every 3s.
  useEffect(() => {
    if (hasInitializedActiveNovelRef.current) return undefined;
    hasInitializedActiveNovelRef.current = true;
    let cancelled = false;
    (async () => {
      const activeEntry = await refreshActiveNovelState();
      if (cancelled || !activeEntry) return;
    })();
    return () => { cancelled = true; };
  }, [refreshActiveNovelState]);

  useEffect(() => {
    if (!window.mana?.novel?.onActiveChanged) return undefined;
    const off = window.mana.novel.onActiveChanged((payload) => {
      refreshActiveNovelState(payload?.entry ?? null, { forceReload: true }).catch((err) => {
        console.error('[App] active novel push refresh failed', err);
      });
      loadExistingNovels();
    });
    return () => {
      try { off(); } catch {}
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshActiveNovelState]);

  useEffect(() => {
    if (!window.mana?.codex?.onEvent) return undefined;
    let refreshQueued = false;
    const off = window.mana.codex.onEvent((payload) => {
      if (!payload?.committedResources?.length || (payload.novelId && payload.novelId !== activeNovelId) || refreshQueued) return;
      refreshQueued = true;
      queueMicrotask(() => {
        refreshActiveNovelState(undefined, { forceReload: true }).catch((err) => console.error('[App] Codex commit refresh failed', err)).finally(() => { refreshQueued = false; });
      });
    });
    return () => { try { off(); } catch {} };
  }, [activeNovelId, refreshActiveNovelState]);

  async function loadExistingNovels() {
    if (!window.mana?.novel?.list) return;
    try {
      const list = await window.mana.novel.list();
      setExistingNovels(list || []);
    } catch (err) {
      console.error('[App] load novels failed', err);
    }
  }

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      if (window.mana?.networkStatus?.set) {
        window.mana.networkStatus.set('online').catch(() => {});
      }
    };
    const onOffline = () => {
      setIsOnline(false);
      if (window.mana?.networkStatus?.set) {
        window.mana.networkStatus.set('disconnected').catch(() => {});
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    // Report initial status
    if (window.mana?.networkStatus?.set) {
      window.mana.networkStatus.set(navigator.onLine ? 'online' : 'disconnected').catch(() => {});
    }
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // When coming back online, check for unsynced offline entries
  useEffect(() => {
    if (!isOnline) return;
    const mana = window.mana;
    if (!mana?.offlineLog?.listUnsynced) return;
    (async () => {
      try {
        // Get active novel id from mcp client via novel:active
        const activeNovel = await mana.novel.active();
        const novelId = activeNovel?.id || null;
        const unsynced = await mana.offlineLog.listUnsynced(novelId);
        if (unsynced && unsynced.length > 0) {
          setSyncNovelId(novelId);
          setShowSyncDialog(true);
        }
      } catch (err) {
        console.error('[App] check unsynced failed', err);
      }
    })();
  }, [isOnline]);

  const chapterEntries = useMemo(() => {
    const entries = [];
    novel.volumes.forEach((volume) => {
      volume.sections.forEach((section) => {
        section.chapters.forEach((chapter) => {
          entries.push({
            volumeId: volume.id,
            sectionId: section.id,
            chapter,
            volumeName: volume.name,
            sectionName: section.name,
          });
        });
      });
    });
    return entries;
  }, [novel]);

  const chapterMap = useMemo(() => {
    const m = new Map();
    chapterEntries.forEach((entry) => m.set(entry.chapter.id, entry));
    return m;
  }, [chapterEntries]);

  // Reverse map: fileName → chapterId for search navigation
  const fileNameToChapterId = useMemo(() => {
    const m = {};
    for (const [id, entry] of chapterMap) {
      if (entry.chapter.fileName) m[entry.chapter.fileName] = id;
    }
    return m;
  }, [chapterMap]);

  const ensureChapterContentLoaded = useCallback(async (chapterId) => {
    const ownerId = activeNovelId;
    const entry = chapterMap.get(chapterId);
    if (!entry?.chapter?.fileName || !ownerId || currentProjectRef.current !== ownerId) return null;
    const fileName = entry.chapter.fileName;
    const currentChapter = () => currentProjectRef.current === ownerId
      ? currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(section => section.chapters)).find(ch => ch.id === chapterId && ch.fileName === fileName)
      : null;
    const current = currentChapter();
    if (!current) return null;
    if (current.isContentLoaded || current.isDirty) return current.content || '';
    if (!window.mana?.novel?.readChapterSnapshot) throw new Error('章节快照接口不可用');
    const key = JSON.stringify([ownerId, fileName]);
    const version = (chapterRefreshVersionsRef.current.get(key) || 0) + 1;
    chapterRefreshVersionsRef.current.set(key, version);
    const snapshot = await window.mana.novel.readChapterSnapshot(ownerId, fileName);
    const latest = currentChapter();
    // Lazy opens and pushed updates share the same publication order. Local
    // typing or a newer loaded snapshot also owns its current editor contents.
    if (!latest || chapterRefreshVersionsRef.current.get(key) !== version || latest.isDirty || latest.isContentLoaded) {
      return latest && (latest.isContentLoaded || latest.isDirty) ? (latest.content || '') : null;
    }
    if (!snapshot.exists) { removeMissingChapter(ownerId, fileName); return null; }
    const title = resolveChapterTitle({ metadataTitle: snapshot.metadata?.title, content: snapshot.content, fallbackTitle: latest._title || '' });
    const displayName = title
      ? (/[:：]/.test(latest.displayName || '') ? latest.displayName.replace(/[:：].*$/, `：${title}`) : `${latest.displayName || fileName}：${title}`)
      : latest.displayName;
    const next = mergeChapterIntoNovelTree(currentNovelRef.current, { ...latest, content: snapshot.content,
      lastSavedContent: snapshot.content, generation: snapshot.generation || 'initial', isContentLoaded: true, isDirty: false, _title: title, displayName });
    currentNovelRef.current = next;
    setNovel(next);
    return snapshot.content;
  }, [activeNovelId, chapterMap]);

  // Resource notifications publish only their latest read. Structural deletion also
  // invalidates tree reads; missing drafts stay in the existing conflict UI.
  useEffect(() => {
    const mana = window.mana;
    if (!mana?.novel?.onChapterChanged) return;
    return mana.novel.onChapterChanged(async (data) => {
      const ownerId = data?.novelId || currentProjectRef.current;
      if (!ownerId || ownerId !== currentProjectRef.current) return;
      try {
        if (data.action === 'structure-deleted') {
          ++treeRefreshVersionRef.current;
          const entry = await mana.novel.active();
          if (entry?.id === ownerId) await syncNovelTreeFromDisk(entry);
          return;
        }
        if (!data.name) return;
        const deleted = data.action === 'delete' || data.action === 'deleted';
        // Cancel old lists now; a later structure notification owns its newer
        // post-delete list, so removing the missing node must not cancel it.
        if (deleted) ++treeRefreshVersionRef.current;
        const key = JSON.stringify([ownerId, data.name]);
        const version = (chapterRefreshVersionsRef.current.get(key) || 0) + 1;
        chapterRefreshVersionsRef.current.set(key, version);
        const isCurrent = () => currentProjectRef.current === ownerId
          && chapterRefreshVersionsRef.current.get(key) === version;
        const currentChapter = () => currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(s => s.chapters)).find(ch => ch.fileName === data.name);
        // Notifications invalidate a snapshot; even a delayed delete must read
        // the current resource before removing a filename that may be recreated.
        const snapshot = await mana.novel.readChapterSnapshot(ownerId, data.name);
        if (!isCurrent()) return;
        if (!snapshot.exists) { removeMissingChapter(ownerId, data.name, !deleted); return; }
        const old = currentChapter();
        if (old?.isDirty) {
          if ((snapshot.generation || 'initial') === (old.generation || 'initial')
            && (snapshot.content === old.lastSavedContent || inFlightChapterSavesRef.current.get(key) === snapshot.content)) return;
          clearTimeout(chapterSaveTimersRef.current.get(key)); chapterSaveTimersRef.current.delete(key);
          setSaveConflict({ novelId: ownerId, chapterId: old.id, name: data.name, localContent: old.content,
            diskContent: snapshot.content, generation: snapshot.generation, baseContent: old.lastSavedContent, message: '磁盘内容已变化；本地草稿已保留，请处理冲突。' });
          return;
        }
        if (!old) {
          const entry = await mana.novel.active();
          if (isCurrent() && entry?.id === ownerId) await syncNovelTreeFromDisk(entry);
          return;
        }
        const nextChapter = { ...old, content: snapshot.content, lastSavedContent: snapshot.content, generation: snapshot.generation || 'initial',
          _title: resolveChapterTitle({ metadataTitle: snapshot.metadata?.title, content: snapshot.content }),
          volume: snapshot.metadata?.volume ?? null, section: snapshot.metadata?.section ?? null,
          isContentLoaded: true, isDirty: false };
        if (!isCurrent()) return;
        const next = mergeChapterIntoNovelTree(currentNovelRef.current, nextChapter);
        currentNovelRef.current = next; setNovel(next);
        await refreshAllChapterDisplayNames(ownerId, next);
      } catch (err) { console.error('[App] chapter refresh failed:', err); }
    });
  }, [refreshAllChapterDisplayNames]);

  // Persist volume/section tree structure to novel.json
  const syncStructureToMeta = (novelData) => {
    // Every local membership/name change supersedes a previously captured disk
    // list, including empty nodes and a chapter whose creation is still queued.
    ++treeRefreshVersionRef.current;
    if (!activeNovelId || !window.mana?.novel?.saveMeta) return;
    const novelId = activeNovelId;
    const structure = serializeNovelStructure(novelData || novel);
    const previous = structureSaveQueuesRef.current.get(novelId) || Promise.resolve();
    const save = previous.catch(() => {}).then(() => window.mana.novel.saveMeta(novelId, { structure }));
    structureSaveQueuesRef.current.set(novelId, save);
    save.then(() => {
      if (structureSaveQueuesRef.current.get(novelId) === save) structureSaveQueuesRef.current.delete(novelId);
    }, (err) => {
      // Retain failed metadata writes so a later project switch cannot discard
      // an unsaved empty volume/section. The next flush retries the current tree.
      setSaveToast({ type: 'error', message: `章节结构保存失败：${err?.message || String(err)}` });
    });
    return save;
  };

  const dataTabLabel = (dataType) => {
    const labels = { characters: '角色卡', assets: '资产/物品', world: '世界观', timeline: '时间线', outline: '大纲', style: '文风' };
    return labels[dataType] || dataType;
  };

  const editorTabs = useMemo(() => {
    const chapterTabs = openChapterIds
      .map((id) => chapterMap.get(id)?.chapter)
      .filter(Boolean)
      .map((chapter) => ({
        id: `${TAB_PREFIX}${chapter.id}`,
        chapterId: chapter.id,
        title: chapter.displayName || chapter.fileName,
        language: 'Markdown',
        content: chapter.content,
        type: 'chapter',
      }));
    const settingsTitle = (sid) => {
      switch (sid) {
        case 'language': return t('settings.languageTitle');
        case 'models': return '模型中心';
        case 'storage': return '存储空间';
        case 'lan-remote': return '局域网遥控';
        case 'search': return '搜索引擎';
        case 'skill': return 'Skill';
        default: return `设置: ${sid}`;
      }
    };
    const settingsTabs = openSettingsIds.map((sid) => ({
      id: `${SETTINGS_PREFIX}${sid}`,
      settingsId: sid,
      title: settingsTitle(sid),
      language: 'Settings',
      type: 'settings',
    }));
    // Data view tabs (characters, world, etc.) — shown when activeEditorTab starts with DATA_PREFIX
    const activeDataTabId = activeEditorTab.startsWith(DATA_PREFIX) ? activeEditorTab.slice(DATA_PREFIX.length) : '';
    const dataTabs = activeDataTabId ? [{
      id: `${DATA_PREFIX}${activeDataTabId}`,
      title: dataTabLabel(activeDataTabId),
      type: 'data',
    }] : [];
    return [...chapterTabs, ...settingsTabs, ...dataTabs];
  }, [openChapterIds, openSettingsIds, chapterMap, t, activeEditorTab]);

  const activeChapterId = activeEditorTab.startsWith(TAB_PREFIX)
    ? activeEditorTab.slice(TAB_PREFIX.length)
    : '';
  const activeChapterEntry = activeChapterId ? chapterMap.get(activeChapterId) : null;
  const activeChapter = activeChapterEntry?.chapter ?? null;
  const activeSettingsId = activeEditorTab.startsWith(SETTINGS_PREFIX)
    ? activeEditorTab.slice(SETTINGS_PREFIX.length)
    : '';

  useEffect(() => {
    // Keep configuration actions visible when entering the narrow drawer layout.
    // Users can still reopen chat explicitly using its toolbar button.
    if (activeSettingsId === 'models' && rightPanelDrawer) setRightPanelOpen(false);
  }, [activeSettingsId, rightPanelDrawer]);

  const openChapterInEditor = async (chapterId, jump = null) => {
    if (!chapterMap.get(chapterId)) return;
    const ownerId = activeNovelId;
    const navigationVersion = ++editorNavigationVersionRef.current;
    setPendingEditorJump(null);
    const content = await ensureChapterContentLoaded(chapterId);
    if (content == null || navigationVersion !== editorNavigationVersionRef.current || currentProjectRef.current !== ownerId
      || !currentNovelRef.current.volumes.some(v => v.sections.some(section => section.chapters.some(ch => ch.id === chapterId)))) return;
    setOpenChapterIds((ids) => (ids.includes(chapterId) ? ids : [...ids, chapterId]));
    setActiveEditorTab(`${TAB_PREFIX}${chapterId}`);
    if (jump && Number.isFinite(jump.startOffset)) {
      const start = jump.startOffset;
      const end = Number.isFinite(jump.endOffset) ? jump.endOffset : start;
      setPendingEditorJump({ chapterId, start, end, nonce: Date.now() });
      setEditorJumpStatus(`已跳转到搜索命中 ${start}-${end}`);
      setTimeout(() => setEditorJumpStatus(''), 3500);
    }
  };


  const openSettingsInEditor = (sid) => {
    setOpenSettingsIds((ids) => (ids.includes(sid) ? ids : [...ids, sid]));
    activateEditorTab(`${SETTINGS_PREFIX}${sid}`);
  };

  const openDataInEditor = (dataType, targetId = null, ownerId = activeNovelId) => {
    if (ownerId !== currentProjectRef.current) return;
    setDataFocus(targetId ? { novelId: ownerId, dataType, targetId, nonce: Date.now() } : null);
    const tabId = `${DATA_PREFIX}${dataType}`;
    activateEditorTab(tabId);
  };

  const ensureMarkdownFileName = (name) =>
    name.toLowerCase().endsWith('.md') ? name : `${name}.md`;

  const createVolume = () => {
    const index = novel.volumes.length + 1;
    const volume = {
      id: makeId('volume'),
      name: `卷${index}`,
      sections: [],
    };
    setNovel((n) => {
      const updated = { ...n, volumes: [...n.volumes, volume] };
      syncStructureToMeta(updated);
      return updated;
    });
  };

  const createSection = (volumeId) => {
    setNovel((n) => {
      const updated = {
        ...n,
        volumes: n.volumes.map((volume) => {
          if (volume.id !== volumeId) return volume;
          const idx = volume.sections.length + 1;
          return {
            ...volume,
            sections: [
              ...volume.sections,
              {
                id: makeId('section'),
                name: `节${idx}`,
                chapters: [],
              },
            ],
          };
        }),
      };
      syncStructureToMeta(updated);
      return updated;
    });
  };

  const createChapter = (volumeId, sectionId) => {
    const location = chapterLocationMetadata(novel, volumeId, sectionId);
    let next = chapterEntries.length + 1;
    let fileName = `chapter-${String(next).padStart(3, '0')}.md`;
    const exists = (name) =>
      chapterEntries.some(
        (e) => e.chapter.fileName.toLowerCase() === name.toLowerCase()
      );
    while (exists(fileName)) {
      next += 1;
      fileName = `chapter-${String(next).padStart(3, '0')}.md`;
    }

    const chapter = {
      id: makeId('chapter'),
      ...location,
      fileName,
      content: '',
      lastSavedContent: '',
      isContentLoaded: true,
      isDirty: false,
    };

    const nextNovel = {
      ...novel,
      volumes: novel.volumes.map((volume) => {
        if (volume.id !== volumeId) return volume;
        return {
          ...volume,
          sections: volume.sections.map((section) =>
            section.id === sectionId
              ? { ...section, chapters: [...section.chapters, chapter] }
              : section
          ),
        };
      }),
    };

    currentNovelRef.current = nextNovel;
    setNovel(() => nextNovel);
    syncStructureToMeta(nextNovel);
    refreshAllChapterDisplayNames(activeNovelId, nextNovel).catch(() => {});
    setOpenChapterIds((ids) => (ids.includes(chapter.id) ? ids : [...ids, chapter.id]));
    activateEditorTab(`${TAB_PREFIX}${chapter.id}`);
    // Persist: write empty file to disk
    if (activeNovelId && window.mana?.novel?.saveChapter) {
      const ownerId = activeNovelId;
      chapterSaveQueueRef.current(JSON.stringify([ownerId, fileName]), async () => {
        const snapshot = await window.mana.novel.saveChapter(ownerId, fileName, '', location, { createRevision: false, expectedExists: false });
        applySavedChapterSnapshot(chapter.id, snapshot, { content: '', expectedContent: '', novelId: ownerId, isContentLoaded: true });
        return { snapshot, content: '' };
      }).catch((err) => {
        setSaveToast({ type: 'error', message: `新章节保存失败：${err?.message || String(err)}` });
      });
    }
  };
  
  const closeEditorTab = (tabId) => {
    ++editorNavigationVersionRef.current;
    setPendingEditorJump(null);
    if (tabId.startsWith(TAB_PREFIX)) {
      const chapterId = tabId.slice(TAB_PREFIX.length);
      // Flush save before closing
      const chapterEntry = chapterMap.get(chapterId);
      if (chapterEntry?.chapter?.fileName && activeNovelId && window.mana?.novel?.saveChapter) {
        const ch = chapterEntry.chapter;
        if (ch.isContentLoaded && ch.isDirty) {
          const key = JSON.stringify([activeNovelId, ch.fileName]);
          clearTimeout(chapterSaveTimersRef.current.get(key));
          chapterSaveTimersRef.current.delete(key);
          saveChapterContentToDisk(chapterId, ch.content, {
            source: 'manual',
            revisionLabel: '关闭标签页前保存',
          })
            .catch(() => {});
        }
      }
      setOpenChapterIds((ids) => {
        if (!ids.includes(chapterId)) return ids;
        const currentIndex = ids.indexOf(chapterId);
        const nextIds = ids.filter((id) => id !== chapterId);
        if (activeEditorTab === tabId) {
          const fallbackIndex = Math.max(0, currentIndex - 1);
          const fallbackId = nextIds[fallbackIndex] ?? nextIds[0] ?? '';
          setActiveEditorTab(fallbackId ? `${TAB_PREFIX}${fallbackId}` : '');
        }
        return nextIds;
      });
    } else if (tabId.startsWith(DATA_PREFIX)) {
      setActiveEditorTab('');
    } else if (tabId.startsWith(SETTINGS_PREFIX)) {
      const sid = tabId.slice(SETTINGS_PREFIX.length);
      setOpenSettingsIds((ids) => {
        if (!ids.includes(sid)) return ids;
        const currentIndex = ids.indexOf(sid);
        const nextIds = ids.filter((id) => id !== sid);
        if (activeEditorTab === tabId) {
          const fallbackIndex = Math.max(0, currentIndex - 1);
          const fallbackId = nextIds[fallbackIndex] ?? nextIds[0] ?? '';
          setActiveEditorTab(fallbackId ? `${SETTINGS_PREFIX}${fallbackId}` : '');
        }
        return nextIds;
      });
    }
  };

  const removeDeletedChapterIdsFromTabs = (deletedChapterIds) => {
    if (deletedChapterIds.length === 0) return;
    setOpenChapterIds((ids) => ids.filter((id) => !deletedChapterIds.includes(id)));
    if (activeChapterId && deletedChapterIds.includes(activeChapterId)) {
      setActiveEditorTab('');
    }
  };

  const renameVolume = async (volumeId) => {
    const volume = novel.volumes.find((v) => v.id === volumeId);
    if (!volume) return;
    const name = await window.mana.prompt.show(t('app.renameVolumePrompt'), volume.name);
    if (name == null) return;
    const next = name.trim();
    if (!next) return;
    setNovel((n) => {
      const updated = {
        ...n,
        volumes: n.volumes.map((v) => (v.id === volumeId ? { ...v, name: next } : v)),
      };
      syncStructureToMeta(updated);
      return updated;
    });
  };

  const deleteStructureNode = async (volumeId, sectionId = null) => {
    if (structureDeletionRef.current) return;
    const ownerId = activeNovelId;
    const volume = currentNovelRef.current.volumes.find(v => v.id === volumeId);
    const target = sectionId ? volume?.sections.find(s => s.id === sectionId) : volume;
    if (!target || !ownerId) return;
    if (!window.confirm(t(sectionId ? 'app.deleteSectionConfirm' : 'app.deleteVolumeConfirm').replace('{name}', target.name))) return;
    setDeletingStructure(true);
    const deletion = (async () => {
      await chapterSaveQueueRef.current.drain(ownerId);
      await flushProjectSavesRef.current({ skipDeletion: true });
      await chapterSaveQueueRef.current.drain(ownerId);
      if (currentProjectRef.current !== ownerId) throw new Error('当前项目已变化，请重新确认删除');
      const before = currentNovelRef.current;
      const baseStructure = serializeNovelStructure(before);
      const sections = sectionId ? [target] : volume.sections;
      const chapters = sections.flatMap(s => s.chapters);
      const receipt = await window.mana.novel.deleteStructure(ownerId, {
        volumeId, sectionId, baseStructure, chapterFiles: chapters.map(c => c.fileName),
        confirmed: true, commandId: crypto.randomUUID(),
      });
      if (receipt.novelId !== ownerId) throw new Error('删除回执的项目归属无效');
      if (currentProjectRef.current !== ownerId) return;
      const remaining = currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(s => s.chapters))
        .filter(ch => !receipt.removedFiles.includes(ch.fileName));
      const updated = { ...currentNovelRef.current, volumes: restoreNovelStructure(receipt.structure, remaining) };
      currentNovelRef.current = updated;
      setNovel(updated);
      removeDeletedChapterIdsFromTabs(chapters.map(c => c.id));
      setSaveToast({ type: 'success', message: `已删除${sectionId ? '节' : '卷'}及其下 ${receipt.removedFiles.length} 章` });
      const activeEntry = await window.mana.novel.active();
      if (activeEntry?.id === ownerId) await syncNovelTreeFromDisk(activeEntry);
      await refreshAllChapterDisplayNames(ownerId, currentNovelRef.current).catch(err => {
        setSaveToast({ type: 'warning', message: `删除已完成，显示名称刷新失败：${err?.message || String(err)}` });
      });
    })();
    structureDeletionRef.current = deletion;
    try { await deletion; }
    catch (err) { setSaveToast({ type: 'error', message: `删除失败：${err?.message || String(err)}` }); }
    finally { structureDeletionRef.current = null; setDeletingStructure(false); }
  };

  const deleteVolume = (volumeId) => deleteStructureNode(volumeId);

  const renameSection = async (volumeId, sectionId) => {
    const volume = novel.volumes.find((v) => v.id === volumeId);
    const section = volume?.sections.find((s) => s.id === sectionId);
    if (!section) return;
    const name = await window.mana.prompt.show(t('app.renameSectionPrompt'), section.name);
    if (name == null) return;
    const next = name.trim();
    if (!next) return;
    setNovel((n) => {
      const updated = {
        ...n,
        volumes: n.volumes.map((v) =>
          v.id !== volumeId
            ? v
            : {
                ...v,
                sections: v.sections.map((s) =>
                  s.id === sectionId ? { ...s, name: next } : s
                ),
              }
        ),
      };
      syncStructureToMeta(updated);
      return updated;
    });
  };

  const deleteSection = (volumeId, sectionId) => deleteStructureNode(volumeId, sectionId);

  const renameChapter = async (chapterId) => {
    const entry = chapterMap.get(chapterId);
    const chapter = entry?.chapter;
    if (!entry || !chapter) return;
    const nextTitle = await window.mana.prompt.show('输入章节标题', chapter._title || '');
    if (nextTitle == null) return;
    const raw = nextTitle.trim();
    if (!raw) return;
    // Update in-memory state
    const newDisplayName = chapter.displayName
      ? chapter.displayName.replace(/[:：].*$/, '：' + raw)
      : raw;
    setNovel((n) => ({
      ...n,
      volumes: n.volumes.map((v) => ({
        ...v,
        sections: v.sections.map((s) => ({
          ...s,
          chapters: s.chapters.map((c) =>
            c.id === chapterId ? { ...c, _title: raw, displayName: newDisplayName } : c
          ),
        })),
      })),
    }));
    // Persist to disk (update frontmatter)
    if (activeNovelId) {
      try {
        const content = await ensureChapterContentLoaded(chapterId);
        if (content == null || currentProjectRef.current !== activeNovelId) return;
        saveChapterContentToDisk(chapterId, content, {
          title: raw,
          source: 'manual',
          revisionLabel: '更新章节标题',
          createRevision: true,
        })
          .catch(() => {});
      } catch {
        // ignore eager title persistence failures
      }
    }
  };

  const deleteChapter = async (chapterId) => {
    const entry = chapterMap.get(chapterId);
    const chapter = entry?.chapter;
    if (!chapter) return;
    const confirmText = t('app.deleteChapterConfirm').replace('{name}', chapter.fileName);
    const ok = window.confirm(confirmText);
    if (!ok) return;

    if (!activeNovelId || !chapter.fileName || !window.mana?.novel?.deleteChapter) return;
    try {
      const commandId = globalThis.crypto?.randomUUID?.() || `delete-${Date.now()}-${chapter.id}`;
      const receipt = await window.mana.novel.deleteChapter(activeNovelId, chapter.fileName, { confirmed: true, commandId });
      if (!receipt?.treeChanged && receipt?.reason !== 'not_found') return;
      if (currentProjectRef.current !== activeNovelId) return;
      const snapshot = await window.mana.novel.readChapterSnapshot(activeNovelId, chapter.fileName);
      if (currentProjectRef.current !== activeNovelId) return;
      if (snapshot.exists) {
        const active = await window.mana.novel.active();
        if (active?.id === activeNovelId) await syncNovelTreeFromDisk(active);
        return;
      }
      removeMissingChapter(activeNovelId, chapter.fileName);
      await syncStructureToMeta(currentNovelRef.current);
      await refreshAllChapterDisplayNames(activeNovelId, currentNovelRef.current);
    } catch (err) {
      console.error('[App] delete chapter failed:', err);
      window.alert(err?.message || String(err));
    }
  };

  const [editorSelection, setEditorSelection] = useState({ text: '', start: 0, end: 0 });
  const [editorHasFocus, setEditorHasFocus] = useState(false);
  const [editorScroll, setEditorScroll] = useState({ top: 0, left: 0 });
  const [editorContextMenu, setEditorContextMenu] = useState(null);
  const [feedbackContext, setFeedbackContext] = useState(null);
  const [editorAiStatus, setEditorAiStatus] = useState(null);
  const [editorAiPreview, setEditorAiPreview] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [chapterRevisions, setChapterRevisions] = useState([]);
  const [selectedRevision, setSelectedRevision] = useState(null);
  const [revisionPreview, setRevisionPreview] = useState(null);
  const [historyStatus, setHistoryStatus] = useState('');
  const historyRequestRef = useRef(0);
  const historyIdentityRef = useRef('');
  const historyIdentity = JSON.stringify([activeNovelId, activeChapterId]);
  if (historyIdentityRef.current !== historyIdentity) { historyIdentityRef.current = historyIdentity; historyRequestRef.current++; }

  const [pendingEditorJump, setPendingEditorJump] = useState(null);
  const [editorJumpStatus, setEditorJumpStatus] = useState('');
  const isResizingRightPanelRef = useRef(false);
  const [isRightPanelResizeHover, setIsRightPanelResizeHover] = useState(false);
  const [isRightPanelResizing, setIsRightPanelResizing] = useState(false);
  const editorWorkspaceRef = useRef(null);
  const editorTabRefs = useRef(new Map());

  useEffect(() => {
    const handlePointerMove = (event) => {
      if (!isResizingRightPanelRef.current) return;
      const workspace = editorWorkspaceRef.current?.clientWidth || null;
      const left = editorWorkspaceRef.current?.getBoundingClientRect?.().left || 0;
      setRightPanelWidth(clampRightPanelWidth(window.innerWidth - event.clientX, workspace || window.innerWidth - left));
    };

    const stopResize = () => {
      if (!isResizingRightPanelRef.current) return;
      isResizingRightPanelRef.current = false;
      setIsRightPanelResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopResize);
    window.addEventListener('pointercancel', stopResize);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopResize);
      window.removeEventListener('pointercancel', stopResize);
      stopResize();
    };
  }, []);

  useEffect(() => {
    const handleResize = () => {
      setRightPanelWidth((currentWidth) => clampRightPanelWidth(currentWidth, editorWorkspaceRef.current?.clientWidth || null));
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    const node = editorWorkspaceRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const update = (width) => {
      setRightPanelDrawer((wasDrawer) => width < (wasDrawer ? DRAWER_EXIT_WIDTH : DRAWER_ENTER_WIDTH));
      setRightPanelWidth((currentWidth) => clampRightPanelWidth(currentWidth, width));
    };
    const observer = new ResizeObserver((entries) => update(entries[0]?.contentRect?.width || node.clientWidth));
    update(node.clientWidth);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const tab = editorTabRefs.current.get(activeEditorTab);
    tab?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [activeEditorTab, editorTabs.length]);

  useEffect(() => {
    try {
      window.localStorage.setItem(RIGHT_PANEL_WIDTH_STORAGE_KEY, String(rightPanelWidth));
    } catch {
      /* ignore storage write failures */
    }
  }, [rightPanelWidth]);

  const startResizeRightPanel = useCallback((event) => {
    event.preventDefault();
    isResizingRightPanelRef.current = true;
    setIsRightPanelResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);
  const chapterEditorRef = useRef(null);
  const pendingEditorSelectionRef = useRef(null);

  const showSaveToast = useCallback((type, message) => {
    setSaveToast({ type, message });
    setTimeout(() => setSaveToast(null), 3000);
  }, []);

  const saveChapterContentToDisk = useCallback(async (chapterId, content, options = {}) => {
    if (!chapterId || !activeNovelId) return null;
    const entry = chapterMap.get(chapterId);
    if (!entry?.chapter?.fileName || !window.mana?.novel?.saveChapter) return null;
    const name = entry.chapter.fileName;
    const novelId = activeNovelId;
    const source = options.source || 'manual';
    const key = JSON.stringify([novelId, name]);
    const expectedContent = source.startsWith('ai') ? entry.chapter.content : content;
    return chapterSaveQueueRef.current(key, async (previousSavedContent) => {
      const currentChapter = currentProjectRef.current === novelId
        ? currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(s => s.chapters)).find(c => c.id === chapterId)
        : null;
      if (deletedChapterDraftsRef.current.has(key)) throw new Error('chapter snapshot mismatch: 章节已删除，需明确恢复');
      const baseContent = Object.prototype.hasOwnProperty.call(options, 'baseContent')
        ? options.baseContent
        : (previousSavedContent ?? currentChapter?.lastSavedContent ?? entry.chapter.lastSavedContent ?? '');
      const chapTitle = Object.prototype.hasOwnProperty.call(options, 'title')
        ? options.title : getChapterSaveTitle(currentChapter || entry.chapter, content);
      try {
        inFlightChapterSavesRef.current.set(key, content);
        const saved = await window.mana.novel.saveChapter(
          novelId,
          name,
          content,
          { title: chapTitle },
          {
            baseContent,
            expectedExists: true,
            expectedGeneration: options.generation ?? currentChapter?.generation ?? entry.chapter.generation ?? 'initial',
            source,
            revisionLabel: options.revisionLabel || (source === 'autosave' ? '自动保存' : '手动保存'),
            createRevision: options.createRevision !== false,
            verifiedContentHash: options.verifiedContentHash || undefined,
          }
        );
        applySavedChapterSnapshot(chapterId, saved, {
          content, expectedContent, novelId, isContentLoaded: true, isDirty: false,
        });
        return { snapshot: saved, content };
      } catch (err) {
        const reason = err?.message || String(err);
        if (/snapshot mismatch/i.test(reason) && currentProjectRef.current === novelId) {
          const snapshot = await window.mana.novel.readChapterSnapshot(novelId, name);
          if (currentProjectRef.current === novelId) {
            const chapter = currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(s => s.chapters)).find(c => c.id === chapterId)
              || { ...entry.chapter, content, isDirty: true };
            if (!snapshot.exists) retainDeletedChapterDraft(novelId, chapter);
            else setSaveConflict({ novelId, chapterId, name,
              localContent: chapter.content ?? content, diskContent: snapshot.content, generation: snapshot.generation, baseContent,
              message: (snapshot.generation || 'initial') !== (chapter.generation || 'initial')
                ? '原章节已被删除并重建。本地草稿已保留，请核对当前资源后决定。'
                : '磁盘上的章节已变化，请选择如何处理。' });
          }
        }
        throw err;
      } finally {
        inFlightChapterSavesRef.current.delete(key);
      }
    });
  }, [activeNovelId, chapterMap, applySavedChapterSnapshot]);

  flushProjectSavesRef.current = async ({ skipDeletion = false } = {}) => {
    if (!skipDeletion && structureDeletionRef.current) await structureDeletionRef.current;
    // Re-read after each await: typing can continue while a save is in flight.
    while (true) {
      const chapter = currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(s => s.chapters))
        .find(ch => ch.isContentLoaded && ch.isDirty && ch.fileName);
      if (!chapter) {
        const pendingStructure = structureSaveQueuesRef.current.get(activeNovelId);
        if (!pendingStructure) return;
        try { await pendingStructure; }
        catch { await syncStructureToMeta(currentNovelRef.current); }
        // A user may type while metadata is being saved; check drafts again.
        continue;
      }
      const key = JSON.stringify([activeNovelId, chapter.fileName]);
      clearTimeout(chapterSaveTimersRef.current.get(key));
      chapterSaveTimersRef.current.delete(key);
      const saved = await saveChapterContentToDisk(chapter.id, chapter.content || '', {
        source: 'manual', revisionLabel: '切换项目前保存',
      });
      if (!saved) throw new Error('章节保存接口不可用，无法安全切换项目');
    }
  };

  const flushActiveChapterToDisk = useCallback(async ({ silent = false, resourceRef, novelId } = {}) => {
    if (novelId && novelId !== activeNovelId) throw new Error('编辑目标已切换，请返回原项目发送');
    if (resourceRef && !resourceRef.startsWith('chapter:')) return;
    const targetChapterId = resourceRef ? [...chapterMap.entries()].find(([, value]) => `chapter:${value.chapter.fileName}` === resourceRef)?.[0] : activeChapterId;
    if (resourceRef && !targetChapterId) throw new Error('目标章节已不存在');
    if (!targetChapterId || !activeNovelId) return;
    const entry = chapterMap.get(targetChapterId);
    if (!entry?.chapter?.fileName) return;
    if (!entry.chapter.isContentLoaded || !entry.chapter.isDirty) {
      if (!silent) setSaveStatus(null);
      return;
    }
    const name = entry.chapter.fileName;
    const content = targetChapterId === activeChapterId ? (activeChapter?.content || '') : (entry.chapter.content || '');
    if (!window.mana?.novel?.saveChapter) return;
    const key = JSON.stringify([activeNovelId, name]);
    clearTimeout(chapterSaveTimersRef.current.get(key));
    chapterSaveTimersRef.current.delete(key);
    if (!silent) setSaveStatus('saving');
    try {
      await saveChapterContentToDisk(targetChapterId, content, {
        source: silent ? 'autosave' : 'manual',
        revisionLabel: silent ? '自动保存' : '手动保存',
      });
      if (!silent) {
        setSaveStatus('saved');
        showSaveToast('success', '已保存到磁盘');
        setTimeout(() => setSaveStatus(null), 2000);
      } else {
        setSaveStatus(null);
      }
    } catch (err) {
      setSaveStatus('save-failed');
      const reason = err?.message || String(err);
      if (!silent) showSaveToast('error', `保存失败：${reason}`);
      console.error('[editor-save]', reason);
      throw err;
    }
  }, [activeChapterId, activeNovelId, activeChapter, chapterMap, showSaveToast, saveChapterContentToDisk]);

  const supplementActiveChapter = useCallback(async () => {
    if (preparingChapterScanRef.current) return;
    const ownerId = activeNovelId;
    const chapter = chapterMap.get(activeChapterId)?.chapter;
    if (!ownerId || !chapter?.fileName || !chapter.isContentLoaded) return;
    const navigationVersion = editorNavigationVersionRef.current;
    preparingChapterScanRef.current = true;
    setPreparingChapterScan(true);
    try {
      await flushActiveChapterToDisk({ novelId: ownerId, resourceRef: `chapter:${chapter.fileName}`, silent: true });
      if (currentProjectRef.current !== ownerId || editorNavigationVersionRef.current !== navigationVersion) return;
      const current = currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(s => s.chapters)).find(item => item.id === chapter.id);
      if (!current || current.fileName !== chapter.fileName) throw new Error('章节已变化，请重新发起补充');
      if (current.isDirty) throw new Error('正文仍有未保存修改，请保存后重新发起补充');
      setInitialChapterScan({ novelId: ownerId, chapterNames: [chapter.fileName] });
      loadExistingNovels();
      setShowImportPanel(true);
    } catch (error) {
      if (currentProjectRef.current === ownerId) showSaveToast('error', error?.message || String(error));
    } finally {
      preparingChapterScanRef.current = false;
      setPreparingChapterScan(false);
    }
  }, [activeNovelId, activeChapterId, chapterMap, flushActiveChapterToDisk, showSaveToast]);

  const manualSave = useCallback(async () => {
    try {
      await flushActiveChapterToDisk();
    } catch (err) {
      // flushActiveChapterToDisk already reported the save failure.
    }
  }, [flushActiveChapterToDisk]);

  const updateActiveChapterContent = (content, { scheduleSave = true } = {}) => {
    if (!activeChapterId) return;
    const updateDraft = (n) => ({
      ...n,
      volumes: n.volumes.map((v) => ({
        ...v,
        sections: v.sections.map((s) => ({
          ...s,
          chapters: s.chapters.map((c) =>
            c.id === activeChapterId ? { ...c, content, isContentLoaded: true, isDirty: true } : c
          ),
        })),
      })),
    });
    currentNovelRef.current = updateDraft(currentNovelRef.current);
    setNovel(updateDraft);
    // Save to project file on disk (debounced per chapter)
    const chapterEntry = chapterMap.get(activeChapterId);
    if (scheduleSave && chapterEntry?.chapter?.fileName && activeNovelId) {
      const name = chapterEntry.chapter.fileName;
      const key = JSON.stringify([activeNovelId, name]);
      clearTimeout(chapterSaveTimersRef.current.get(key));
      chapterSaveTimersRef.current.set(key, setTimeout(async () => {
        chapterSaveTimersRef.current.delete(key);
        if (window.mana?.novel?.saveChapter) {
          try {
            await saveChapterContentToDisk(activeChapterId, content, {
              source: 'autosave',
              revisionLabel: '自动保存',
            });
            if (currentProjectRef.current === activeNovelId) setSaveStatus(null);
          } catch {
            if (currentProjectRef.current === activeNovelId) setSaveStatus('save-failed');
          }
        }
      }, 2000));
    }
  };

  // Save chapter before screen lock (visibilitychange → hidden)
  const saveContentRef = useRef('');
  useEffect(() => { saveContentRef.current = activeChapter?.content || ''; }, [activeChapter?.content]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') return;
      if (!activeNovelId || !activeChapterId) return;
      const chapterEntry = chapterMap.get(activeChapterId);
      if (!chapterEntry?.chapter?.fileName) return;
      if (!chapterEntry.chapter.isContentLoaded || !chapterEntry.chapter.isDirty) return;
      const name = chapterEntry.chapter.fileName;
      const content = saveContentRef.current;
      const key = JSON.stringify([activeNovelId, name]);
      clearTimeout(chapterSaveTimersRef.current.get(key));
      chapterSaveTimersRef.current.delete(key);
      saveChapterContentToDisk(activeChapterId, content, {
        source: 'autosave',
        revisionLabel: '自动保存',
      })
        .then(() => {
          if (currentProjectRef.current === activeNovelId) setSaveStatus(null);
        })
        .catch(() => {
          if (currentProjectRef.current === activeNovelId) setSaveStatus('save-failed');
        });
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [activeNovelId, activeChapterId, chapterMap, saveChapterContentToDisk]);

  useEffect(() => {
    setEditorSelection({ text: '', start: 0, end: 0 });
    setEditorHasFocus(false);
    setEditorScroll({ top: 0, left: 0 });
    setEditorAiPreview(null);
    setHistoryOpen(false);
    setChapterRevisions([]);
    setSelectedRevision(null);
    setRevisionPreview(null);
    setEditorJumpStatus('');
  }, [activeChapterId, activeNovelId]);

  // One owner selects the conflict UI. Chapter navigation clears only ordinary
  // chapter conflicts; deleted drafts remain actionable across tabs/projects.
  useEffect(() => {
    setSaveConflict(current => {
      if (current?.novelId === activeNovelId && (current.deleted || current.chapterId === activeChapterId)) return current;
      return [...deletedChapterDraftsRef.current.values()].find(draft => draft.novelId === activeNovelId) || null;
    });
  }, [activeChapterId, activeNovelId, saveConflict]);

  useEffect(() => {
    const pending = pendingEditorSelectionRef.current;
    const editor = chapterEditorRef.current;
    if (!pending || !editor) return;
    pendingEditorSelectionRef.current = null;
    try {
      editor.focus();
      editor.setSelectionRange(pending.start, pending.end);
    } catch {
      // ignore DOM selection failures
    }
  }, [activeChapter?.content]);

  const handleEditorSelection = (selection) => {
    const start = Number.isFinite(selection?.start) ? selection.start : 0;
    const end = Number.isFinite(selection?.end) ? selection.end : start;
    setEditorSelection({ text: String(selection?.text || ''), start, end });
  };

  const handleTextSelect = (e) => {
    const target = e.target;
    if (!target || typeof target.selectionStart !== 'number') return;
    const start = target.selectionStart;
    const end = target.selectionEnd;
    const text = target.value.substring(start, end);
    setEditorSelection({ text, start, end });
  };

  useEffect(() => {
    if (!editorContextMenu) return undefined;
    const close = () => setEditorContextMenu(null);
    const onKeyDown = (event) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [editorContextMenu]);

  // Global keyboard shortcut: Ctrl+F / Cmd+F to open search sidebar
  // Intercepts even when editor textarea is focused (overrides browser "find in page")
  useEffect(() => {
    const onKeyDown = (e) => {
      const isMac = navigator.platform.toLowerCase().includes('mac');
      const modifier = isMac ? e.metaKey : e.ctrlKey;
      if (modifier && e.key === 'f') {
        e.preventDefault();
        setActiveSidebarItem('search');
        // Auto-focus the search input after React renders
        requestAnimationFrame(() => {
          document.getElementById('search-input')?.focus();
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const openEditorContextMenu = useCallback((event, selectionInfo = null) => {
    event.preventDefault();
    event.stopPropagation();
    if (selectionInfo) handleEditorSelection(selectionInfo);
    else handleTextSelect(event);
    const fallback = selectionInfo || editorSelection;
    const start = Number.isFinite(fallback?.start) ? fallback.start : 0;
    const end = Number.isFinite(fallback?.end) ? fallback.end : start;
    const selectedText = String(fallback?.text || '');
    const x = Math.min(event.clientX, Math.max(8, window.innerWidth - EDITOR_CONTEXT_MENU_WIDTH - 8));
    const y = Math.min(event.clientY, Math.max(8, window.innerHeight - 260));
    setEditorContextMenu({
      x,
      y,
      hasSelection: end > start && !!selectedText.trim(),
      start,
      end,
    });
  }, [editorSelection]);

  const overlaySelection = useMemo(() => {
    if (!activeChapter) return null;
    const current = activeChapter.content || '';
    const cachedText = String(editorSelection.text || '');
    if (!cachedText) return null;
    if (typeof editorSelection.start === 'number' && typeof editorSelection.end === 'number') {
      const slice = current.substring(editorSelection.start, editorSelection.end);
      if (editorSelection.end > editorSelection.start && slice === cachedText) {
        return { start: editorSelection.start, end: editorSelection.end, text: cachedText };
      }
    }
    const first = current.indexOf(cachedText);
    const last = current.lastIndexOf(cachedText);
    if (first >= 0 && first === last) {
      return { start: first, end: first + cachedText.length, text: cachedText };
    }
    return null;
  }, [activeChapter, editorSelection]);

  const resolveEditorSelectionRange = useCallback((mode = 'replace') => {
    if (!activeChapter) {
      throw new Error('当前没有打开的章节');
    }

    const current = activeChapter.content || '';
    const editorRange = chapterEditorRef.current?.getSelectionRange?.();
    if (editorRange && typeof editorRange.start === 'number' && typeof editorRange.end === 'number') {
      const start = editorRange.start;
      const end = editorRange.end;
      const text = current.substring(start, end);
      if (mode === 'insert' || (end > start && text)) {
        return { start, end, text };
      }
    }

    const cached = editorSelection;
    const cachedText = String(cached.text || '');
    if (typeof cached.start === 'number' && typeof cached.end === 'number') {
      const slice = current.substring(cached.start, cached.end);
      if (mode === 'insert' || (cached.end > cached.start && slice === cachedText && cachedText)) {
        return { start: cached.start, end: cached.end, text: slice };
      }
    }

    if (mode === 'replace' && cachedText) {
      const first = current.indexOf(cachedText);
      const last = current.lastIndexOf(cachedText);
      if (first >= 0 && first === last) {
        return { start: first, end: first + cachedText.length, text: cachedText };
      }
    }

    if (mode === 'replace') {
      throw new Error('未找到稳定的选中文本，请重新选中后再让 AI 替换');
    }
    throw new Error('未找到稳定的光标位置，请重新聚焦编辑器后再试');
  }, [activeChapter, editorSelection]);

  const resolveVerifiedPreviewRange = (rangeOverride, current, mode) => {
    const start = Number(rangeOverride?.expectedStart);
    const end = Number(rangeOverride?.expectedEnd);
    if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
    if (start < 0 || end < start || end > current.length) throw new Error('已验证预览的编辑范围无效，请重新生成预览');
    const expectedText = String(rangeOverride?.expectedText || '');
    if (current.substring(start, end) !== expectedText) throw new Error('章节内容或目标范围在确认前已变化，请重新生成预览');
    if (mode === 'replace' && end <= start) throw new Error('已验证预览没有稳定的选中文本，请重新选择后再试');
    return { start, end, text: expectedText };
  };

  const persistChatEditorMutation = async (currentContent, nextContent, rangeOverride, revisionLabel) => {
    if (!activeChapterId || !activeChapter) throw new Error('当前没有打开的章节');
    const saveKey = activeChapter.fileName ? JSON.stringify([activeNovelId, activeChapter.fileName]) : '';
    if (saveKey) {
      clearTimeout(chapterSaveTimersRef.current.get(saveKey));
      chapterSaveTimersRef.current.delete(saveKey);
    }
    updateActiveChapterContent(nextContent, { scheduleSave: false });
    setSaveStatus('saving');
    try {
      const saved = await saveChapterContentToDisk(activeChapterId, nextContent, {
        source: 'ai-chat',
        revisionLabel,
        baseContent: currentContent,
        verifiedContentHash: rangeOverride?.verifiedContentHash || undefined,
      });
      if (!saved) throw new Error('章节保存接口没有返回落盘结果');
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus(null), 2000);
      return saved;
    } catch (err) {
      // The chat tool must not report success for a React-only edit. Roll the
      // editor back if the atomic save/readback failed and keep the pending
      // confirmation alive in the main process.
      updateActiveChapterContent(currentContent, { scheduleSave: false });
      setSaveStatus('save-failed');
      throw err;
    }
  };

  const replaceSelectedText = async (replacement, rangeOverride = null) => {
    if (!activeChapterId || !activeChapter) throw new Error('当前没有打开的章节');
    const current = activeChapter.content;
    const { start, end } = resolveVerifiedPreviewRange(rangeOverride, current, 'replace') || resolveEditorSelectionRange('replace');
    const before = current.substring(0, start);
    const after = current.substring(end);
    const newContent = before + replacement + after;
    await persistChatEditorMutation(current, newContent, rangeOverride, '聊天 AI 替换选中文本');
    const nextPos = start + replacement.length;
    pendingEditorSelectionRef.current = { start, end: nextPos };
    setEditorSelection({ text: '', start: nextPos, end: nextPos });
    return `Text replaced successfully (${end - start} chars)`;
  };

  const replaceTextNearCursor = async (targetText, replacement, rangeOverride = null) => {
    if (!activeChapterId || !activeChapter) throw new Error('当前没有打开的章节');
    const current = activeChapter.content || '';
    const needle = String(targetText || '');
    if (!needle) throw new Error('targetText 不能为空');

    const verifiedRange = resolveVerifiedPreviewRange(rangeOverride, current, 'replace');
    if (verifiedRange) {
      const nextContent = current.substring(0, verifiedRange.start) + replacement + current.substring(verifiedRange.end);
      await persistChatEditorMutation(current, nextContent, rangeOverride, '聊天 AI 替换光标附近文本');
      const nextPos = verifiedRange.start + replacement.length;
      pendingEditorSelectionRef.current = { start: verifiedRange.start, end: nextPos };
      setEditorSelection({ text: '', start: nextPos, end: nextPos });
      return `Text replaced near cursor successfully (${verifiedRange.end - verifiedRange.start} chars)`;
    }

    const selectionCoversTarget = (selectedText) => {
      const text = String(selectedText || '');
      if (!text) return false;
      const preferred = collectPreferredTextMatches(text, needle);
      return preferred.matches.length === 1
        && preferred.matches[0].start === 0
        && preferred.matches[0].end === text.length;
    };

    const editorRange = chapterEditorRef.current?.getSelectionRange?.();
    const domStart = editorRange && typeof editorRange.start === 'number' ? editorRange.start : null;
    const domEnd = editorRange && typeof editorRange.end === 'number' ? editorRange.end : null;
    const selectedFromDom = domStart != null && domEnd != null ? current.substring(domStart, domEnd) : '';
    if (domStart != null && domEnd != null && domEnd > domStart && selectionCoversTarget(selectedFromDom)) {
      return replaceSelectedText(replacement, rangeOverride);
    }

    const cached = editorSelection;
    const cachedText = String(cached.text || '');
    if (typeof cached.start === 'number' && typeof cached.end === 'number' && cached.end > cached.start) {
      const slice = current.substring(cached.start, cached.end);
      if (slice === cachedText && selectionCoversTarget(cachedText)) {
        const before = current.substring(0, cached.start);
        const after = current.substring(cached.end);
        const nextContent = before + replacement + after;
        await persistChatEditorMutation(current, nextContent, rangeOverride, '聊天 AI 替换光标附近文本');
        const nextPos = cached.start + replacement.length;
        pendingEditorSelectionRef.current = { start: cached.start, end: nextPos };
        setEditorSelection({ text: '', start: nextPos, end: nextPos });
        return `Text replaced near cursor successfully (${cached.end - cached.start} chars)`;
      }
    }

    const matches = collectPreferredTextMatches(current, needle).matches;
    if (!matches.length) {
      throw new Error('当前章节中找不到目标文本，请重新读取后再试');
    }
    if (matches.length === 1) {
      const only = matches[0];
      const before = current.substring(0, only.start);
      const after = current.substring(only.end);
      const nextContent = before + replacement + after;
      await persistChatEditorMutation(current, nextContent, rangeOverride, '聊天 AI 替换光标附近文本');
      const nextPos = only.start + replacement.length;
      pendingEditorSelectionRef.current = { start: only.start, end: nextPos };
      setEditorSelection({ text: '', start: nextPos, end: nextPos });
      return `Text replaced near cursor successfully (${only.end - only.start} chars)`;
    }

    const anchor = domStart != null
      ? domStart
      : typeof cached.start === 'number'
        ? cached.start
        : null;
    if (anchor == null) {
      throw new Error('目标文本有多处命中，请先让用户把光标放到目标文本旁边，或直接选中后再试');
    }

    const distanceToRange = (range) => {
      if (anchor >= range.start && anchor <= range.end) return 0;
      return Math.min(Math.abs(anchor - range.start), Math.abs(anchor - range.end));
    };
    const ranked = matches
      .map((range) => ({ ...range, distance: distanceToRange(range) }))
      .sort((a, b) => a.distance - b.distance || a.start - b.start);
    const best = ranked[0];
    if (!best) {
      throw new Error('未能根据当前光标定位到目标文本');
    }
    if (ranked[1] && ranked[1].distance === best.distance) {
      throw new Error('当前光标附近仍有多个等距命中，请再把光标放近一点，或直接手动选中文本');
    }

    const before = current.substring(0, best.start);
    const after = current.substring(best.end);
    const nextContent = before + replacement + after;
    await persistChatEditorMutation(current, nextContent, rangeOverride, '聊天 AI 替换光标附近文本');
    const nextPos = best.start + replacement.length;
    pendingEditorSelectionRef.current = { start: best.start, end: nextPos };
    setEditorSelection({ text: '', start: nextPos, end: nextPos });
    return `Text replaced near cursor successfully (${best.end - best.start} chars)`;
  };

  const insertTextAtCursor = async (text, rangeOverride = null) => {
    if (!activeChapterId || !activeChapter) throw new Error('当前没有打开的章节');
    const current = activeChapter.content;
    const { start, end } = resolveVerifiedPreviewRange(rangeOverride, current, 'insert') || resolveEditorSelectionRange('insert');
    const before = current.substring(0, start);
    const after = current.substring(end);
    const newContent = before + text + after;
    await persistChatEditorMutation(current, newContent, rangeOverride, '聊天 AI 插入文本');
    const nextPos = start + text.length;
    pendingEditorSelectionRef.current = { start: nextPos, end: nextPos };
    setEditorSelection({ text: '', start: nextPos, end: nextPos });
    return `Text inserted successfully (${text.length} chars)`;
  };

  const loadEditorDeAiBaseline = useCallback(async (range) => {
    const current = activeChapter?.content || '';
    const contextText = current.substring(Math.max(0, range.start - 1800), Math.min(current.length, range.end + 900));
    const [styleResult, charactersResult] = await Promise.allSettled([
      activeNovelId && window.mana?.novel?.readStyleMemory
        ? window.mana.novel.readStyleMemory(activeNovelId)
        : Promise.resolve(''),
      activeNovelId && window.mana?.novel?.listCharacters
        ? window.mana.novel.listCharacters(activeNovelId)
        : Promise.resolve([]),
    ]);
    const fullStyleMemory = styleResult.status === 'fulfilled' ? styleBody(String(styleResult.value || '')) : '';
    const styleMemory = fullStyleMemory.length > 6000
      ? `[仅载入最近的文风记忆]\n${fullStyleMemory.slice(-6000)}`
      : fullStyleMemory;
    const characters = charactersResult.status === 'fulfilled' ? charactersResult.value : [];
    const referenceSamples = editorDeAiReferenceSamples(current, range);
    return {
      styleMemory,
      characterVoices: editorDeAiCharacterVoices(characters, contextText),
      referenceSamples,
      dialogueSamples: referenceSamples.filter((item) => /^[“"「『]/u.test(item) || /[”"」』]$/u.test(item)),
      povRule: '保持选中文本当前的人称和视角距离，不切换 POV，也不替 POV 人物解释其未明确表达的心理。',
      rhythmRule: '以前后文和作者当前保留段落的句长、停顿与段落疏密为准，保留粗粝、跳跃、留白和不规则节奏。',
    };
  }, [activeChapter, activeNovelId]);

  const buildEditorAiUserPrompt = useCallback((action, range, customInstruction = '', deAiBaseline = null) => {
    const current = activeChapter?.content || '';
    const before = current.substring(Math.max(0, range.start - 1800), range.start);
    const after = current.substring(range.end, Math.min(current.length, range.end + 900));
    const selectedText = current.substring(range.start, range.end);
    const instruction = customInstruction || action.instruction;
    const lines = [
      instruction,
      '',
      `当前章节：${activeChapter?.displayName || activeChapter?.fileName || '未命名章节'}`,
    ];
    if (deAiBaseline) {
      lines.push('', '作品与人物基线（只读软参考，不得复制原句）：');
      if (deAiBaseline.styleMemory) lines.push('', '文风记忆：', deAiBaseline.styleMemory);
      if (deAiBaseline.characterVoices?.length) lines.push('', `人物声音基线：${JSON.stringify(deAiBaseline.characterVoices)}`);
      if (deAiBaseline.referenceSamples?.length) lines.push('', '作者当前保留的相邻段落：', deAiBaseline.referenceSamples.join('\n\n'));
      if (deAiBaseline.dialogueSamples?.length) lines.push('', '本章既有对白样本：', deAiBaseline.dialogueSamples.join('\n'));
      lines.push('', `POV：${deAiBaseline.povRule}`, `场景节奏：${deAiBaseline.rhythmRule}`);
    }
    if (before) lines.push('', '光标/选区前文：', before);
    if (selectedText) lines.push('', '选中文本：', selectedText);
    if (after) lines.push('', '选区/光标后文：', after);
    return lines.join('\n');
  }, [activeChapter]);

  const cleanEditorAiOutput = (text) => {
    let output = String(text || '').trim();
    output = output.replace(/^```(?:\w+)?\s*/u, '').replace(/\s*```$/u, '').trim();
    return output;
  };

  const buildDiffParts = (before, after) => {
    const diffs = diffMatchPatch.diff_main(String(before || ''), String(after || ''));
    diffMatchPatch.diff_cleanupSemantic(diffs);
    return diffs.map(([kind, text], index) => ({ id: `${index}-${kind}`, kind, text }));
  };

  const runEditorAiAction = useCallback(async (actionId, customInstruction = '') => {
    const action = EDITOR_AI_ACTIONS[actionId];
    if (!action || !activeChapter) return;
    setEditorContextMenu(null);
    let range;
    try {
      range = resolveEditorSelectionRange(action.mode === 'insert' ? 'insert' : 'replace');
      if (action.requiresSelection && !String(range.text || '').trim()) {
        throw new Error('请先选中需要处理的文本');
      }
    } catch (err) {
      showSaveToast('error', err?.message || String(err));
      return;
    }

    try {
      await flushActiveChapterToDisk({ silent: true });
      const resourceRef = `chapter:${activeChapter.fileName}`;
      const context = await window.mana.codex.getResourceContext({ novelId: activeNovelId, resourceRef });
      const current = currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(s => s.chapters)).find(ch => ch.fileName === activeChapter.fileName);
      if (currentProjectRef.current !== activeNovelId || !current || current.content !== activeChapter.content) throw new Error('准备期间正文或项目已变化，请重新选择');
      const editScope = { mode: action.mode === 'insert' ? 'insertion' : 'selection', resourceRef, baseHash: context.baseHash, start: range.start, end: range.end };
      const prompt = customInstruction || action.instruction;
      window.dispatchEvent(new CustomEvent('mana:codex-prompt', { detail: {
        text: `${prompt}\n目标章节：${activeChapter.fileName}。${range.text ? `仅处理当前选区 ${range.start}-${range.end}` : `光标位置 ${range.start}`}。请读取最新资源，自行完成必要审查，并使用 Codex 原生 apply_patch 修改工作区文件；展示差异并等待确认。`,
        skillName: actionId === 'deAi' ? 'mana-de-ai' : 'mana-fiction-writing', executionMode:'ordinary',
        novelId: activeNovelId, editorContext: { novelId: activeNovelId, resourceRef }, editScope,
      } }));
      setRightPanelOpen(true);
      showSaveToast('success', `已交给 Codex：${action.label}`);
    } catch (err) {
      showSaveToast('error', `${action.label}失败：${err?.message || String(err)}`);
    }
  }, [
    activeChapter, activeNovelId,
    flushActiveChapterToDisk,
    resolveEditorSelectionRange,
    showSaveToast,
  ]);

  const runCustomEditorAiAction = useCallback(async () => {
    const instruction = await window.mana?.prompt?.show?.('告诉 AI 如何处理选中文本:', '改得更有张力，但保持剧情不变');
    if (instruction == null || !instruction.trim()) return;
    await runEditorAiAction('rewrite', `按用户要求处理选中文本：${instruction.trim()}。只输出处理后的正文，不要解释。`);
  }, [runEditorAiAction]);

  const acceptEditorAiPreview = useCallback(async (overrideReview = false) => {
    if (!editorAiPreview || !activeChapterId || !activeChapter) return;
    const { range, output, mode, actionLabel } = editorAiPreview;
    const current = activeChapter.content || '';
    const start = Math.max(0, Math.min(range.start, current.length));
    const end = mode === 'insert'
      ? start
      : Math.max(start, Math.min(range.end, current.length));
    if (mode !== 'insert' && current.substring(start, end) !== range.text) {
      showSaveToast('error', '原文已变化，请重新生成 AI 预览');
      return;
    }
    const nextContent = current.substring(0, start) + output + current.substring(end);
    let verification = editorAiPreview.verification || null;
    if (current !== editorAiPreview.baseContent || !verification?.contentHash) {
      setEditorAiPreview((preview) => preview ? { ...preview, baseContent: current, verification: { ...(preview.verification || {}), status: 'running' } } : preview);
      try {
        verification = await window.mana?.novel?.verifyChapterContent?.(activeNovelId, {
          name: activeChapter.fileName,
          displayName: activeChapter.displayName || activeChapter.fileName,
          title: getChapterSaveTitle(activeChapter, nextContent),
          content: nextContent,
          baseContent: current,
          userText: editorAiPreview.customInstruction || editorAiPreview.actionLabel || '编辑器 AI 章节变更',
          editorContext: {
            type: 'chapter',
            novelId: activeNovelId,
            chapterFileName: activeChapter.fileName,
            title: activeChapter.displayName || activeChapter.fileName,
            selectedText: range.text || '',
          },
        });
      } catch (err) {
        verification = {
          status: 'blocked', checks: [], blockingCount: 1, contentHash: '',
          hardBlockingCount: 1, canOverride: false,
          issues: [{ severity: 'blocking', summary: err?.message || String(err) }],
        };
      }
      setEditorAiPreview((preview) => preview ? { ...preview, baseContent: current, verification } : preview);
    }
    const hasReviewWarnings = verification?.status !== 'passed' || Number(verification?.blockingCount || 0) > 0;
    const canUserOverride = verification?.canOverride === true
      && Number(verification?.hardBlockingCount || 0) === 0
      && !!verification?.contentHash;
    if (!verification?.contentHash || (hasReviewWarnings && !(overrideReview && canUserOverride))) {
      showSaveToast(
        'error',
        canUserOverride
          ? '存在创作/一致性警告；如确认接受，请使用“仍然保存”'
          : '写入保护未通过，章节内容保持不变'
      );
      return;
    }
    const nextPos = start + output.length;
    setSaveStatus('saving');
    try {
      await saveChapterContentToDisk(activeChapterId, nextContent, {
        source: overrideReview && hasReviewWarnings ? 'ai-user-overridden' : 'ai',
        revisionLabel: overrideReview && hasReviewWarnings
          ? `${actionLabel || 'AI 修改'}（用户接受创作警告）`
          : (actionLabel || 'AI 修改'),
        baseContent: current,
        verifiedContentHash: verification.contentHash,
      });
      pendingEditorSelectionRef.current = mode === 'insert'
        ? { start: nextPos, end: nextPos }
        : { start, end: nextPos };
      setEditorSelection({ text: '', start: nextPos, end: nextPos });
      setSaveStatus('saved');
      showSaveToast('success', overrideReview && hasReviewWarnings
        ? `${actionLabel || 'AI 修改'}已按你的决定保存（保留创作警告）`
        : `${actionLabel || 'AI 修改'}已应用并保存`);
      setTimeout(() => setSaveStatus(null), 2000);
      setEditorAiPreview(null);
    } catch (err) {
      setSaveStatus('save-failed');
      const message = err?.message || String(err);
      const snapshotConflict = /snapshot mismatch|快照.*(?:冲突|不一致)|正文.*(?:已变化|发生变化)/iu.test(message);
      if (snapshotConflict) {
        setEditorAiPreview((preview) => preview ? {
          ...preview,
          verification: {
            ...(preview.verification || {}),
            status: 'blocked',
            canOverride: false,
            blockingCount: 1,
            overrideableBlockingCount: 0,
            hardBlockingCount: 1,
            issues: [{ severity: 'blocking', summary: '章节在预览后发生变化，请基于最新正文重新生成。' }],
          },
        } : preview);
      }
      showSaveToast('error', snapshotConflict
        ? '章节在预览后发生变化；旧预览不能覆盖新内容，请重新生成'
        : `AI 修改保存失败：${message}`);
    }
  }, [activeChapter, activeChapterId, activeNovelId, editorAiPreview, saveChapterContentToDisk, showSaveToast]);

  const regenerateEditorAiPreview = useCallback(async () => {
    if (!editorAiPreview) return;
    await runEditorAiAction(editorAiPreview.actionId, editorAiPreview.customInstruction || '');
  }, [editorAiPreview, runEditorAiAction]);

  const openChapterHistory = useCallback(async () => {
    const request = ++historyRequestRef.current;
    if (!activeNovelId || !activeChapter?.fileName || !window.mana?.novel?.listChapterRevisions) return;
    setHistoryOpen(true);
    setHistoryStatus('加载历史中...');
    setSelectedRevision(null);
    setRevisionPreview(null);
    try {
      const revisions = await window.mana.novel.listChapterRevisions(activeNovelId, activeChapter.fileName);
      if (request !== historyRequestRef.current) return;
      setChapterRevisions(Array.isArray(revisions) ? revisions : []);
      setHistoryStatus(revisions?.length ? '' : '暂无历史记录');
    } catch (err) {
      if (request === historyRequestRef.current) setHistoryStatus(err?.message || String(err));
    }
  }, [activeChapter?.fileName, activeNovelId]);

  const selectChapterRevision = useCallback(async (revision) => {
    if (!activeNovelId || !activeChapter?.fileName || !revision?.id) return;
    const request = ++historyRequestRef.current;
    setSelectedRevision(revision);
    setRevisionPreview(null);
    setHistoryStatus('读取版本中...');
    try {
      const detail = await window.mana.novel.readChapterRevision(activeNovelId, activeChapter.fileName, revision.id);
      if (request !== historyRequestRef.current) return;
      setRevisionPreview({ ...detail, novelId: activeNovelId, fileName: activeChapter.fileName });
      setHistoryStatus('');
    } catch (err) {
      if (request === historyRequestRef.current) setHistoryStatus(err?.message || String(err));
    }
  }, [activeChapter?.fileName, activeNovelId]);

  const restoreSelectedRevision = useCallback(async () => {
    if (!activeNovelId || !activeChapterId || !activeChapter?.fileName || !selectedRevision?.id || !revisionPreview?.previewHash || revisionPreview.entry?.id !== selectedRevision.id || revisionPreview.novelId !== activeNovelId || revisionPreview.fileName !== activeChapter.fileName) return;
    const restoreRequest = historyRequestRef.current;
    setHistoryStatus('恢复中...');
    const novelId = activeNovelId;
    const chapterId = activeChapterId;
    const fileName = activeChapter.fileName;
    const key = JSON.stringify([novelId, fileName]);
    const expectedContent = currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(s => s.chapters))
      .find(ch => ch.id === chapterId)?.content;
    clearTimeout(chapterSaveTimersRef.current.get(key));
    chapterSaveTimersRef.current.delete(key);
    try {
      await chapterSaveQueueRef.current(key, async (previousSavedContent) => {
        const current = currentNovelRef.current.volumes.flatMap(v => v.sections.flatMap(s => s.chapters)).find(ch => ch.id === chapterId);
        const restored = await window.mana.novel.restoreChapterRevision(novelId, fileName, selectedRevision.id, {
          previewHash: revisionPreview.previewHash,
          targetHash: revisionPreview.targetHash,
          targetGeneration: revisionPreview.targetGeneration,
          baseContent: previousSavedContent ?? current?.lastSavedContent ?? activeChapter.lastSavedContent ?? '',
        });
        applySavedChapterSnapshot(chapterId, restored, {
          content: restored.content || '', expectedContent, novelId,
          isContentLoaded: true, isDirty: false,
        });
        return { snapshot: restored, content: restored.content || '' };
      });
      if (currentProjectRef.current !== novelId || historyIdentityRef.current !== JSON.stringify([novelId, chapterId]) || historyRequestRef.current !== restoreRequest) return;
      setHistoryStatus('已恢复并保存');
      showSaveToast('success', '已恢复历史版本');
      await openChapterHistory();
    } catch (err) {
      if (historyIdentityRef.current === JSON.stringify([novelId, chapterId]) && historyRequestRef.current === restoreRequest) setHistoryStatus(err?.message || String(err));
    }
  }, [activeChapter?.fileName, activeChapterId, activeNovelId, applySavedChapterSnapshot, openChapterHistory, selectedRevision?.id, revisionPreview, activeChapter?.lastSavedContent, showSaveToast]);

  const useDiskConflictVersion = useCallback(() => {
    if (!saveConflict) return;
    if (saveConflict.deleted) {
      deletedChapterDraftsRef.current.delete(JSON.stringify([saveConflict.novelId, saveConflict.name]));
      setSaveConflict(null); setSaveStatus(null); showSaveToast('success', '已放弃被删除章节的本地草稿'); return;
    }
    const diskContent = saveConflict.diskContent || '';
    setNovel((n) => ({
      ...n,
      volumes: n.volumes.map((v) => ({
        ...v,
        sections: v.sections.map((s) => ({
          ...s,
          chapters: s.chapters.map((c) =>
            c.id === saveConflict.chapterId
              ? { ...c, content: diskContent, lastSavedContent: diskContent, generation: saveConflict.generation || 'initial', isContentLoaded: true, isDirty: false }
              : c
          ),
        })),
      })),
    }));
    setSaveConflict(null);
    setSaveStatus(null);
    showSaveToast('success', '已使用磁盘版本');
  }, [saveConflict, showSaveToast]);

  const keepLocalConflictVersion = useCallback(async () => {
    if (!saveConflict) return;
    setSaveStatus('saving');
    try {
      if (saveConflict.deleted) {
        if (currentProjectRef.current !== saveConflict.novelId) throw new Error('请返回草稿所属项目恢复');
        const restored = await window.mana.novel.saveChapter(saveConflict.novelId, saveConflict.name, saveConflict.localContent || '', {}, {
          expectedExists: false, baseContent: '', createRevision: true, source: 'manual', revisionLabel: '明确恢复已删除章节草稿',
        });
        const ownerId = saveConflict.novelId;
        const key = JSON.stringify([ownerId, saveConflict.name]);
        await syncNovelTreeFromDisk(await window.mana.novel.active());
        // The save notification may start a newer full-tree read. Its applied
        // result, rather than the superseded caller, completes the UI readback.
        let pending;
        let refreshed;
        do {
          pending = treeRefreshPendingRef.current;
          refreshed = await pending;
        } while (pending !== treeRefreshPendingRef.current && currentProjectRef.current === ownerId);
        const version = chapterRefreshVersionsRef.current.get(key);
        const snapshot = await window.mana.novel.readChapterSnapshot(ownerId, saveConflict.name);
        const present = currentProjectRef.current === ownerId && currentNovelRef.current.volumes.some(v => v.sections.some(section => section.chapters.some(ch => ch.fileName === saveConflict.name)));
        if (!refreshed || !present || chapterRefreshVersionsRef.current.get(key) !== version || !snapshot.exists || snapshot.generation !== restored.generation || snapshot.content !== (saveConflict.localContent || '')) {
          throw new Error('恢复后的章节再次变化或目录尚未同步，草稿已保留，请核对后重试');
        }
        deletedChapterDraftsRef.current.delete(key);
        setSaveConflict(current => current === saveConflict ? null : current);
        setSaveStatus('saved'); showSaveToast('success', '草稿已明确恢复为未分组章节'); return;
      }
      await saveChapterContentToDisk(saveConflict.chapterId, saveConflict.localContent || '', {
        source: 'manual',
        revisionLabel: '冲突后保留本地版本',
        baseContent: saveConflict.diskContent || '',
        generation: saveConflict.generation || 'initial',
      });
      setSaveConflict(null);
      setSaveStatus('saved');
      showSaveToast('success', '已保存本地版本');
      setTimeout(() => setSaveStatus(null), 2000);
    } catch (err) {
      setSaveStatus('save-failed');
      showSaveToast('error', `冲突处理失败：${err?.message || String(err)}`);
    }
  }, [saveChapterContentToDisk, saveConflict, showSaveToast]);

  const editorContext = useMemo(() => {
    const base = {
      novelId: activeNovelId,
      selectedText: editorSelection.text,
      chapterCount: chapterEntries.length,
    };
    if (activeChapter) {
      return {
        ...base,
        type: 'chapter',
        title: activeChapter.fileName,
        chapterFileName: activeChapter.fileName,
        chapterDisplayName: activeChapter.displayName || activeChapter.fileName,
        content: activeChapter.content,
        chapterId: activeChapterId,
        selectionStart: editorSelection.start,
        selectionEnd: editorSelection.end,
        revision: String(activeChapter.revision || activeChapter.updatedAt || ''),
      };
    }
    if (activeSettingsId) {
      return { ...base, type: 'settings', title: `设置: ${activeSettingsId}` };
    }
    return { ...base, type: 'none', title: '' };
  }, [activeChapter, activeChapterId, activeSettingsId, editorSelection, activeNovelId, chapterEntries]);

  const activeEditor = activeChapter
    ? {
        content: activeChapter.content,
        language: 'Markdown',
      }
    : {
    content: '',
    language: 'Plain Text',
  };

  return (
    <div
      inert={deletingStructure ? true : undefined}
      aria-busy={deletingStructure}
      className="flex w-screen bg-vscode-bg text-vscode-text overflow-hidden"
      style={{
        height: 'var(--mana-app-height, 100dvh)',
        boxSizing: 'border-box',
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      
      {feedbackContext && <FeedbackDialog context={feedbackContext} onClose={() => setFeedbackContext(null)} />}
      {/* Activity Bar (Leftmost narrow sidebar) */}
      <div className="w-12 bg-vscode-activity-bar flex flex-col items-center py-2 justify-between border-r border-vscode-panel-border z-10">
        <div className="flex flex-col gap-2 w-full">
          <ActivityBarItem 
            icon={<FileText size={24} />} 
            active={activeSidebarItem === 'explorer'} 
            onClick={() => setActiveSidebarItem('explorer')} 
            label={t('app.explorer')}
          />
          <ActivityBarItem
            icon={<Search size={24} />}
            active={activeSidebarItem === 'search'}
            onClick={() => setActiveSidebarItem('search')}
            label={t('app.search')}
          />
          {/* NOTE: 源代码管理功能尚未完成，暂时隐藏 */}
          {/* <ActivityBarItem
            icon={<GitBranch size={24} />}
            active={activeSidebarItem === 'source-control'}
            onClick={() => setActiveSidebarItem('source-control')}
            label={t('app.sourceControl')}
          /> */}
        </div>
        <div className="flex flex-col gap-2 w-full mb-2">
          <button type="button" data-testid="feedback-open" onClick={() => setFeedbackContext({ currentNovelId: activeNovelId, editorContext })} className="py-3 text-xs text-gray-400 hover:text-white" title="反馈问题与查看同步状态">反馈</button>
          <ActivityBarItem
            icon={<Cpu size={24} />}
            active={activeEditorTab.startsWith(SETTINGS_PREFIX)}
            onClick={() => openSettingsInEditor('models')}
            label="模型配置"
          />
           <ActivityBarItem
            icon={<Settings size={24} />}
            active={activeSidebarItem === 'settings'}
            onClick={() => {
              setActiveSidebarItem('settings');
            }}
            label={t('app.settings')}
          />
        </div>
      </div>

      {/* Sidebar */}
      <div className="w-64 bg-vscode-sidebar flex flex-col border-r border-vscode-panel-border">
        {activeSidebarItem === 'explorer' ? (
          <>
            {/* Top: Explorer (章节列表) */}
            <div className="flex-1 flex flex-col min-h-0">
              <div className="h-9 px-4 flex items-center text-xs font-bold tracking-wide uppercase text-gray-400">
                <span className="flex-1">{t('app.explorer')}</span>
                {activeNovelId && (
                  <button
                    type="button"
                    className="text-gray-500 hover:text-gray-200 text-[10px] px-1"
                    title="从磁盘刷新章节列表"
                    onClick={async () => {
                      const mana = window.mana;
                      if (!mana?.novel) return;
                      try {
                        const active = await mana.novel.active();
                        if (active) await syncNovelTreeFromDisk(active);
                      } catch {}
                    }}
                  >↻</button>
                )}
              </div>
              <div className="flex-1 overflow-y-auto p-2 text-sm">
                {!activeNovelId ? (
                  <div className="px-2 py-3 text-gray-500 text-xs text-center">
                    未打开小说项目
                    <div className="mt-1 text-gray-600 text-[10px]">
                      点击顶部「小说」按钮选择项目<br/>或点击「导入」导入外部小说
                    </div>
                    <button
                      type="button"
                      className="mt-2 px-3 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px]"
                      onClick={async () => {
                        const mana = window.mana;
                        if (!mana?.fs) return;
                        try {
                          const dir = await mana.fs.pickDirectory({ title: '选择项目目录' });
                          if (!dir) return;
                          const title = dir.split(/[/\\]/).pop() || 'Untitled';
                          const r = await mana.novel.create({ title, dir });
                          if (r?.id) {
                            await mana.novel.open(r.id);
                            await refreshActiveNovelState();
                          }
                        } catch (err) {
                          console.error('Create novel failed:', err);
                        }
                      }}
                    >
                      创建新项目
                    </button>
                  </div>
                ) : novel.volumes.length === 0 ? (
                  <div className="px-2 py-2 text-gray-500 text-xs text-center">
                    <div className="mb-1">{t('app.noVolumes')}</div>
                    <button
                      type="button"
                      className="text-blue-400 hover:text-blue-300 underline text-[10px]"
                      onClick={() => { setInitialChapterScan(null); loadExistingNovels(); setShowImportPanel(true); }}
                    >
                      点击导入外部小说添加章节
                    </button>
                  </div>
                ) : (
                  novel.volumes.map((volume) => (
                    <div key={volume.id} data-volume-id={volume.id} className="mb-1">
                      <div className="group flex items-center gap-1 pl-2 pr-1 py-1 hover:bg-vscode-active-item">
                        <span className="flex-1 text-left pl-2 pr-1 py-0.5 text-gray-300">{volume.name}</span>
                        <button
                          type="button"
                          className="text-gray-400 hover:text-white text-xs px-1"
                          title={t('app.newSection')}
                          onClick={(e) => { e.stopPropagation(); createSection(volume.id); }}
                        >+节</button>
                        <button
                          type="button"
                          className="text-gray-400 hover:text-white text-xs px-1"
                          title={t('app.renameVolume')}
                          onClick={(e) => { e.stopPropagation(); renameVolume(volume.id); }}
                        >✎</button>
                        <button
                          type="button"
                          className="text-gray-400 hover:text-red-300 text-xs px-1"
                          title={t('app.deleteVolume')}
                          onClick={(e) => { e.stopPropagation(); deleteVolume(volume.id); }}
                        >🗑</button>
                      </div>
                      {volume.sections.length === 0 ? (
                        <div className="pl-8 py-1 text-xs text-gray-500">{t('app.noSections')}</div>
                      ) : (
                        volume.sections.map((section) => (
                          <div key={section.id} data-section-id={section.id}>
                            <div className="group flex items-center gap-1 pl-6 pr-1 py-1 hover:bg-vscode-active-item">
                              <span className="flex-1 text-left pl-2 pr-1 py-0.5 text-gray-400">{section.name}</span>
                              <button
                                type="button"
                                className="text-gray-400 hover:text-white text-xs px-1"
                                title={t('app.newChapter')}
                                onClick={(e) => { e.stopPropagation(); createChapter(volume.id, section.id); }}
                              >+章</button>
                              <button
                                type="button"
                                className="text-gray-400 hover:text-white text-xs px-1"
                                title={t('app.renameSection')}
                                onClick={(e) => { e.stopPropagation(); renameSection(volume.id, section.id); }}
                              >✎</button>
                              <button
                                type="button"
                                className="text-gray-400 hover:text-red-300 text-xs px-1"
                                title={t('app.deleteSection')}
                                onClick={(e) => { e.stopPropagation(); deleteSection(volume.id, section.id); }}
                              >🗑</button>
                            </div>
                            {section.chapters.length === 0 ? (
                              <div className="pl-10 py-1 text-xs text-gray-500">{t('app.noChapters')}</div>
                            ) : (
                              section.chapters.map((chapter) => (
                                <div key={chapter.id} className="group flex items-center gap-1 pl-10 pr-1 py-1 hover:bg-vscode-active-item">
                                  <button
                                    type="button"
                                    data-testid="chapter-tree-item"
                                    data-chapter-file={chapter.fileName}
                                    className="flex-1 text-left pl-2 pr-1 py-0.5 cursor-pointer"
                                    onClick={() => openChapterInEditor(chapter.id)}
                                  >{chapter.displayName || chapter.fileName}</button>
                                  <button
                                    type="button"
                                    className="text-gray-400 hover:text-white text-xs px-1"
                                    title={t('app.renameChapter')}
                                    onClick={(e) => { e.stopPropagation(); renameChapter(chapter.id); }}
                                  >✎</button>
                                  <button
                                    type="button"
                                    className="text-gray-400 hover:text-red-300 text-xs px-1"
                                    title={t('app.deleteChapter')}
                                    onClick={(e) => { e.stopPropagation(); deleteChapter(chapter.id); }}
                                  >🗑</button>
                                </div>
                              ))
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  ))
                )}
              </div>
                {activeNovelId ? (
                  <NovelDataBrowser onOpenTab={openDataInEditor} />
                ) : null}
            </div>

            {/* Bottom: Outline (大纲) */}
            <div className="h-1/3 border-t border-vscode-panel-border flex flex-col min-h-0">
              <div className="h-9 px-4 flex items-center text-xs font-bold tracking-wide uppercase text-gray-400">
                {t('app.novelStructure')}
              </div>
              <div className="flex-1 overflow-y-auto p-2 text-sm">
                {activeChapter ? (
                  (() => {
                    const headings = parseMarkdownOutline(activeChapter.content);
                    if (headings.length === 0) {
                      return <div className="px-2 py-1 text-gray-500 text-xs">{t('app.noOutline')}</div>;
                    }
                    return (
                      <div className="space-y-0.5">
                        {headings.map((h, i) => (
                          <div
                            key={i}
                            className="text-gray-400 hover:text-white hover:bg-vscode-active-item px-2 py-0.5 rounded cursor-pointer truncate"
                            style={{ paddingLeft: `${8 + (h.level - 1) * 12}px` }}
                            title={h.text}
                          >
                            {h.text}
                          </div>
                        ))}
                      </div>
                    );
                  })()
                ) : (
                  <div className="px-2 py-1 text-gray-500 text-xs">{t('app.noActiveChapter')}</div>
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="h-9 px-4 flex items-center text-xs font-bold tracking-wide uppercase text-gray-400">
              {activeSidebarItem === 'source-control' && t('app.sourceControl')}
              {activeSidebarItem === 'settings' && t('app.settings')}
            </div>
            <div className="flex-1 overflow-y-auto">
              {activeSidebarItem === 'search' && (
                <SearchPanel
                  novelId={activeNovelId}
                  onOpenChapter={(fileName, jump, ownerId) => {
                    if (ownerId !== currentProjectRef.current) return;
                    const id = fileNameToChapterId[fileName];
                    if (id) {
                      openChapterInEditor(id, jump || null);
                    }
                  }}
                  onOpenCharacter={(id, ownerId) => openDataInEditor('characters', id, ownerId)}
                  onOpenAsset={(id, ownerId) => openDataInEditor('assets', id, ownerId)}
                  onOpenWorld={(ownerId) => openDataInEditor('world', null, ownerId)}
                  onOpenTimeline={(ownerId) => openDataInEditor('timeline', null, ownerId)}
                  onSwitchSidebar={() => setActiveSidebarItem('explorer')}
                />
              )}
              {activeSidebarItem === 'settings' && (
                <div className="text-sm px-2 py-2">
                  <AppSettingsPanel
                    onOpenInEditor={openSettingsInEditor}
                    activeSettingsId={activeSettingsId}
                  />
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Main Editor Area */}
      <div className="flex-1 flex flex-col bg-vscode-editor-bg min-w-0">
        
        {/* Tabs */}
        <div className="flex bg-vscode-sidebar border-b border-vscode-panel-border min-h-9 min-w-0 overflow-hidden">
          <div className="flex flex-1 min-w-0 overflow-x-auto overflow-y-hidden" data-testid="editor-tab-strip" role="tablist" aria-label="打开的编辑器标签">
            {editorTabs.map((tab) => (
              <TabItem
                key={tab.id}
                tabId={tab.id}
                title={tab.title}
                active={tab.id === activeEditorTab}
                onClick={() => activateEditorTab(tab.id)}
                onClose={() => closeEditorTab(tab.id)}
                tabRef={(node) => {
                  if (node) editorTabRefs.current.set(tab.id, node);
                  else editorTabRefs.current.delete(tab.id);
                }}
              />
            ))}
            {editorTabs.length === 0 && (
              <div className="px-3 py-1.5 text-xs text-gray-500 flex items-center">
                {t('app.noOpenFiles')}
              </div>
            )}
          </div>
          <div className="flex shrink-0 border-l border-vscode-panel-border bg-vscode-sidebar" data-testid="editor-fixed-actions">
            <div className="px-2 flex items-center gap-3 text-xs shrink-0">
              <div className="shrink-0">
                <WorkspaceSwitcher onBeforeActiveNovelChange={() => flushProjectSavesRef.current()} onImportExternal={() => { setInitialChapterScan(null); loadExistingNovels(); setShowImportPanel(true); }} onActiveNovelChanged={refreshActiveNovelState} />
              </div>
              <div className="shrink-0 whitespace-nowrap">
                <RuntimeStatusIndicator />
              </div>
            </div>
            <button
              type="button"
              className={`px-3 text-xs flex items-center gap-1 border-l border-vscode-panel-border shrink-0 ${rightPanelOpen ? 'text-white bg-vscode-active-item' : 'text-gray-400 hover:text-gray-200'}`}
              onClick={() => setRightPanelOpen((v) => !v)}
              title={t('app.aiChat')}
            >
              <MessageSquare size={14} />
              <span className="hidden sm:inline">{t('app.aiChat')}</span>
            </button>
          </div>
        </div>

        {/* Editor + Right Panel row */}
        <div ref={editorWorkspaceRef} className="flex-1 flex min-h-0 relative" data-testid="editor-workspace" data-chat-layout={rightPanelDrawer ? 'drawer' : 'split'}>
          {/* Editor Content */}
          <div className="flex-1 min-h-0 overflow-hidden">
            {activeEditorTab.startsWith(TAB_PREFIX) && activeChapter ? (
              <div className="flex flex-col h-full">
                <div className="relative flex-1 min-h-0 overflow-hidden">
                  <ChapterEditor
                    ref={chapterEditorRef}
                    value={activeEditor.content}
                    placeholder={t('app.markdownInputPlaceholder')}
                    onChange={(nextContent) => updateActiveChapterContent(nextContent)}
                    onSelectionChange={handleEditorSelection}
                    onContextMenu={openEditorContextMenu}
                    onScroll={(scroll) => setEditorScroll(scroll)}
                    onSaveShortcut={manualSave}
                    jumpRange={pendingEditorJump?.chapterId === activeChapterId ? pendingEditorJump : null}
                  />
                  {overlaySelection ? (
                    <div
                      data-editor-selection-overlay="visible"
                      className="pointer-events-none absolute right-3 top-3 rounded border border-blue-400/40 bg-blue-500/15 px-2 py-1 text-[11px] text-blue-100 shadow-lg"
                    >
                      已选中 {overlaySelection.text.length} 字
                    </div>
                  ) : null}
                  {editorContextMenu ? (
                    <div
                      className="fixed z-50 w-[220px] overflow-hidden rounded border border-vscode-panel-border bg-[#252526] py-1 text-xs text-gray-200 shadow-2xl"
                      style={{ left: editorContextMenu.x, top: editorContextMenu.y }}
                      onPointerDown={(e) => e.stopPropagation()}
                      role="menu"
                    >
                      {[
                        'rewrite',
                        'expand',
                        'shorten',
                        'deAi',
                        'strongerScene',
                      ].map((actionId) => {
                        const action = EDITOR_AI_ACTIONS[actionId];
                        const disabled = editorAiStatus || (action.requiresSelection && !editorContextMenu.hasSelection);
                        return (
                          <button
                            key={actionId}
                            type="button"
                            className={`flex w-full items-center justify-between px-3 py-1.5 text-left ${disabled ? 'cursor-not-allowed text-gray-500' : 'hover:bg-vscode-active-item hover:text-white'}`}
                            disabled={!!disabled}
                            onClick={() => runEditorAiAction(actionId)}
                          >
                            <span>{action.label}</span>
                          </button>
                        );
                      })}
                      <div className="my-1 h-px bg-vscode-panel-border" />
                      <button
                        type="button"
                        className={`flex w-full items-center justify-between px-3 py-1.5 text-left ${editorAiStatus ? 'cursor-not-allowed text-gray-500' : 'hover:bg-vscode-active-item hover:text-white'}`}
                        disabled={!!editorAiStatus}
                        onClick={() => runEditorAiAction('continue')}
                      >
                        <span>{EDITOR_AI_ACTIONS.continue.label}</span>
                      </button>
                      <button
                        type="button"
                        className={`flex w-full items-center justify-between px-3 py-1.5 text-left ${editorAiStatus || !editorContextMenu.hasSelection ? 'cursor-not-allowed text-gray-500' : 'hover:bg-vscode-active-item hover:text-white'}`}
                        disabled={!!editorAiStatus || !editorContextMenu.hasSelection}
                        onClick={runCustomEditorAiAction}
                      >
                        <span>自定义 AI 修改...</span>
                      </button>
                    </div>
                  ) : null}
                </div>
                <div className="h-6 border-t border-vscode-panel-border flex items-center px-2 gap-2 shrink-0 bg-vscode-sidebar/50">
                  {editorAiStatus ? (
                    <span className="text-[10px] text-blue-300">{editorAiStatus}中...</span>
                  ) : null}
                  {saveStatus === 'save-failed' ? (
                    <span className="text-[10px] text-rose-400 flex items-center gap-1">
                      保存失败
                      <button
                        type="button"
                        onClick={async () => {
                          const entry = chapterMap.get(activeChapterId);
                          if (entry?.chapter?.fileName && activeNovelId) {
                            setSaveStatus('saving');
                            try {
                              await saveChapterContentToDisk(activeChapterId, activeChapter.content, {
                                source: 'manual',
                                revisionLabel: '重试保存',
                              });
                              setSaveStatus('saved');
                              setTimeout(() => setSaveStatus(null), 2000);
                            } catch { setSaveStatus('save-failed'); }
                          }
                        }}
                        className="text-blue-400 hover:text-blue-300 underline"
                      >重试</button>
                    </span>
                  ) : saveStatus === 'saving' ? (
                    <span className="text-[10px] text-gray-500">保存中…</span>
                  ) : saveStatus === 'saved' ? (
                    <span className="text-[10px] text-green-400">已保存到磁盘</span>
                  ) : null}
                  {editorJumpStatus ? (
                    <span className="text-[10px] text-blue-300">{editorJumpStatus}</span>
                  ) : null}
                  <div className="flex-1" />
                  <button
                    type="button"
                    data-testid="supplement-chapter-data"
                    onClick={supplementActiveChapter}
                    disabled={preparingChapterScan || !activeChapter?.isContentLoaded || !activeChapter?.fileName}
                    className="text-[10px] text-gray-400 hover:text-gray-200 underline disabled:opacity-40"
                  >
                    {preparingChapterScan ? '准备中…' : '本章补充资料'}
                  </button>
                  <button
                    type="button"
                    onClick={() => openChapterHistory()}
                    className="text-[10px] text-gray-400 hover:text-gray-200 underline"
                  >
                    历史
                  </button>
                  <span className="text-[10px] text-gray-500">字数 {getChapterWordCount(activeEditor.content)}</span>
                  <span className="text-[9px] text-gray-600">自动保存至项目文件</span>
                </div>
              </div>
            ) : activeEditorTab.startsWith(SETTINGS_PREFIX) && activeSettingsId ? (
              <SettingsTabContent settingsId={activeSettingsId} />
            ) : activeEditorTab.startsWith(DATA_PREFIX) ? (
              <DataTabContent dataType={activeEditorTab.slice(DATA_PREFIX.length)} novelId={activeNovelId} focusTarget={dataFocus} />
            ) : (
              <div className="flex flex-col items-center justify-center h-full text-gray-500">
                {!activeNovelId ? (
                  <div className="text-center space-y-2">
                    <div className="text-base text-gray-400">欢迎使用小说写作助手</div>
                    <div className="text-xs text-gray-600">
                      在左侧项目栏点击「打开已有项目」导入小说目录<br/>
                      或点击「导入」导入外部小说文件（.md / .txt / .epub）
                    </div>
                  </div>
                ) : (
                  <span className="italic">{t('app.selectOrOpenFile')}</span>
                )}
              </div>
            )}
          </div>

          {/* Right AI Chat Panel */}
          <div
            className={`border-l border-vscode-panel-border flex flex-col bg-vscode-panel-bg transition-[width] duration-200 overflow-hidden ${rightPanelDrawer ? 'absolute inset-y-0 right-0 z-30 shadow-[-16px_0_28px_rgba(0,0,0,0.3)]' : 'relative'} ${rightPanelOpen ? 'shrink-0' : 'w-0'}`}
            style={rightPanelOpen ? { width: `${rightPanelWidth}px` } : undefined}
          >
            {rightPanelOpen && (
              <div
                className="absolute inset-y-0 left-0 z-20 flex w-3 -translate-x-1/2 cursor-col-resize items-center justify-center touch-none"
                onPointerDown={startResizeRightPanel}
                onPointerEnter={() => setIsRightPanelResizeHover(true)}
                onPointerLeave={() => setIsRightPanelResizeHover(false)}
                title="拖拽调整宽度"
              >
                <div
                  className={`h-full w-px transition-all duration-150 ${isRightPanelResizing ? 'bg-blue-300 shadow-[0_0_0_1px_rgba(147,197,253,0.45)]' : isRightPanelResizeHover ? 'bg-blue-400/80 shadow-[0_0_0_1px_rgba(96,165,250,0.25)]' : 'bg-vscode-panel-border/80'}`}
                />
                <div
                  className={`pointer-events-none absolute left-1/2 top-1/2 h-12 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full transition-all duration-150 ${isRightPanelResizing ? 'bg-blue-400/70 shadow-[0_0_12px_rgba(96,165,250,0.35)]' : isRightPanelResizeHover ? 'bg-blue-400/45' : 'bg-transparent'}`}
                />
              </div>
            )}
            <div className="h-8 border-b border-vscode-panel-border flex items-center px-3 justify-between shrink-0">
              <span className="text-xs font-bold text-gray-400">{t('app.aiChat')}</span>
              <button
                type="button"
                className="text-gray-400 hover:text-white text-xs px-1"
                onClick={() => setRightPanelOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-hidden">
              <AiChatPanel
                key={activeNovelId || "projectless"}
                editorContext={editorContext}
                onReplaceSelectedText={replaceSelectedText}
                onReplaceTextNearCursor={replaceTextNearCursor}
                onInsertTextAtCursor={insertTextAtCursor}
                onBeforeSendMessage={(target) => flushActiveChapterToDisk({ silent: true, novelId: target?.novelId, resourceRef: target?.resourceRef || (target?.chapterFileName ? `chapter:${target.chapterFileName}` : undefined) })}
                onOpenFeedback={setFeedbackContext}
                onOpenModelSettings={() => openSettingsInEditor('models')}
              />
            </div>
          </div>
        </div>

      </div>


      {editorAiPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6" data-testid="editor-ai-preview">
          <div className="flex max-h-[82vh] w-[min(920px,96vw)] flex-col overflow-hidden rounded border border-vscode-panel-border bg-[#1e1e1e] shadow-2xl">
            <div className="flex items-center justify-between border-b border-vscode-panel-border px-4 py-2">
              <div>
                <div className="text-sm font-semibold text-gray-100">{editorAiPreview.actionLabel}预览</div>
                <div className="text-[11px] text-gray-500">确认后才会写入正文并保存</div>
              </div>
              <button type="button" className="text-gray-400 hover:text-white" onClick={() => setEditorAiPreview(null)}>×</button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 text-xs leading-relaxed">
              <div className="mb-2 text-gray-400">差异预览</div>
              <div className="whitespace-pre-wrap rounded border border-vscode-panel-border bg-black/20 p-3 font-mono text-gray-300">
                {buildDiffParts(editorAiPreview.original, editorAiPreview.output).map((part) => (
                  <span
                    key={part.id}
                    className={part.kind === 1 ? 'bg-green-500/20 text-green-200' : part.kind === -1 ? 'bg-rose-500/20 text-rose-200 line-through' : ''}
                  >
                    {part.text}
                  </span>
                ))}
              </div>
              <div data-testid="editor-ai-strict-verification" className={`mt-3 rounded border px-3 py-2 ${editorAiPreview.verification?.status === 'passed' ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200' : editorAiPreview.verification?.status === 'running' ? 'border-sky-500/30 bg-sky-500/10 text-sky-200' : editorAiPreview.verification?.canOverride ? 'border-amber-500/30 bg-amber-500/10 text-amber-100' : 'border-rose-500/30 bg-rose-500/10 text-rose-200'}`}>
                严格验证：{editorAiPreview.verification?.status === 'running'
                  ? '进行中'
                  : editorAiPreview.verification?.status === 'passed'
                    ? '通过'
                    : editorAiPreview.verification?.canOverride
                      ? '发现创作/一致性警告；最终决定权在你'
                      : '写入保护未通过'}
                {Array.isArray(editorAiPreview.verification?.issues) && editorAiPreview.verification.issues.length > 0 && (
                  <div className="mt-1 space-y-1 text-[11px]">
                    {editorAiPreview.verification.issues.slice(0, 6).map((issue, index) => <div key={`${issue.id || 'issue'}-${index}`}>{issue.summary || '验证问题'}</div>)}
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-vscode-panel-border px-4 py-3">
              <button type="button" className="rounded border border-vscode-panel-border px-3 py-1 text-xs text-gray-300 hover:bg-vscode-active-item" onClick={() => navigator.clipboard?.writeText(editorAiPreview.output || '')}>复制结果</button>
              <button type="button" className="rounded border border-vscode-panel-border px-3 py-1 text-xs text-gray-300 hover:bg-vscode-active-item" onClick={regenerateEditorAiPreview} disabled={!!editorAiStatus}>重新生成</button>
              <button type="button" className="rounded border border-vscode-panel-border px-3 py-1 text-xs text-gray-300 hover:bg-vscode-active-item" onClick={() => setEditorAiPreview(null)}>拒绝</button>
              {editorAiPreview.verification?.canOverride === true && Number(editorAiPreview.verification?.hardBlockingCount || 0) === 0 && editorAiPreview.verification?.status !== 'passed' && (
                <button data-testid="editor-ai-override" type="button" className="rounded bg-amber-700 px-4 py-1 text-xs text-white hover:bg-amber-600" onClick={() => acceptEditorAiPreview(true)}>仍然保存</button>
              )}
              <button data-testid="editor-ai-accept" type="button" className="rounded bg-blue-600 px-4 py-1 text-xs text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40" onClick={() => acceptEditorAiPreview(false)} disabled={editorAiPreview.verification?.status !== 'passed' || Number(editorAiPreview.verification?.blockingCount || 0) > 0}>接受并保存</button>
            </div>
          </div>
        </div>
      )}

      {saveConflict && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6" data-testid="editor-save-conflict">
          <div className="flex max-h-[82vh] w-[min(980px,96vw)] flex-col overflow-hidden rounded border border-amber-700/60 bg-[#1e1e1e] shadow-2xl">
            <div className="border-b border-vscode-panel-border px-4 py-2">
              <div className="text-sm font-semibold text-amber-200">保存冲突</div>
              <div className="text-[11px] text-gray-500">{saveConflict.message}</div>
            </div>
            <div className="grid flex-1 grid-cols-2 gap-3 overflow-y-auto p-4 text-xs">
              <div>
                <div className="mb-1 text-gray-400">我的版本</div>
                <pre className="max-h-[52vh] overflow-auto whitespace-pre-wrap rounded border border-vscode-panel-border bg-black/20 p-3 text-gray-300">{saveConflict.localContent}</pre>
              </div>
              <div>
                <div className="mb-1 text-gray-400">磁盘版本</div>
                <pre className="max-h-[52vh] overflow-auto whitespace-pre-wrap rounded border border-vscode-panel-border bg-black/20 p-3 text-gray-300">{saveConflict.diskContent}</pre>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-vscode-panel-border px-4 py-3">
              <button type="button" className="rounded border border-vscode-panel-border px-3 py-1 text-xs text-gray-300 hover:bg-vscode-active-item" onClick={() => navigator.clipboard?.writeText(saveConflict.localContent || '')}>复制本地文本</button>
              <button type="button" className="rounded border border-vscode-panel-border px-3 py-1 text-xs text-gray-300 hover:bg-vscode-active-item" disabled={saveStatus === 'saving'} onClick={useDiskConflictVersion}>{saveConflict.deleted ? '放弃本地草稿' : '使用磁盘版本'}</button>
              <button type="button" className="rounded bg-blue-600 px-4 py-1 text-xs text-white hover:bg-blue-500" disabled={saveStatus === 'saving'} onClick={keepLocalConflictVersion}>{saveConflict.deleted ? '恢复已删除章节' : '保留我的版本并保存'}</button>
            </div>
          </div>
        </div>
      )}

      {historyOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6" data-testid="chapter-history-panel">
          <div className="flex max-h-[84vh] w-[min(980px,96vw)] flex-col overflow-hidden rounded border border-vscode-panel-border bg-[#1e1e1e] shadow-2xl">
            <div className="flex items-center justify-between border-b border-vscode-panel-border px-4 py-2">
              <div>
                <div className="text-sm font-semibold text-gray-100">章节历史</div>
                <div className="text-[11px] text-gray-500">{activeChapter?.displayName || activeChapter?.fileName}</div>
              </div>
              <button type="button" className="text-gray-400 hover:text-white" onClick={() => { historyRequestRef.current++; setHistoryOpen(false); }}>×</button>
            </div>
            <div className="flex min-h-0 flex-1">
              <div className="w-64 shrink-0 overflow-y-auto border-r border-vscode-panel-border p-2 text-xs">
                {chapterRevisions.map((revision) => (
                  <button
                    key={revision.id}
                    type="button"
                    className={`mb-1 w-full rounded px-2 py-2 text-left hover:bg-vscode-active-item ${selectedRevision?.id === revision.id ? 'bg-vscode-active-item text-white' : 'text-gray-300'}`}
                    onClick={() => selectChapterRevision(revision)}
                  >
                    <div className="truncate">{revision.label || revision.source || revision.id}</div>
                    <div className="text-[10px] text-gray-500">{revision.updatedAt || revision.createdAt}</div>
                  </button>
                ))}
                {!chapterRevisions.length && <div className="px-2 py-4 text-gray-500">{historyStatus || '暂无历史记录'}</div>}
              </div>
              <div className="flex-1 overflow-y-auto p-4 text-xs">
                {historyStatus && <div className="mb-2 text-blue-300">{historyStatus}</div>}
                {revisionPreview ? (
                  <>
                    <div className="mb-2 text-gray-400">当前正文 ↔ 历史版本</div>
                    <div className="whitespace-pre-wrap rounded border border-vscode-panel-border bg-black/20 p-3 font-mono text-gray-300">
                      {buildDiffParts(activeChapter?.content || '', revisionPreview.content || '').map((part) => (
                        <span
                          key={part.id}
                          className={part.kind === 1 ? 'bg-green-500/20 text-green-200' : part.kind === -1 ? 'bg-rose-500/20 text-rose-200 line-through' : ''}
                        >
                          {part.text}
                        </span>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="text-gray-500">选择一个历史版本查看差异</div>
                )}
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-vscode-panel-border px-4 py-3">
              <button type="button" className="rounded border border-vscode-panel-border px-3 py-1 text-xs text-gray-300 hover:bg-vscode-active-item" onClick={() => { historyRequestRef.current++; setHistoryOpen(false); }}>关闭</button>
              <button type="button" className="rounded bg-blue-600 px-4 py-1 text-xs text-white hover:bg-blue-500 disabled:opacity-40" onClick={restoreSelectedRevision} disabled={!selectedRevision || !revisionPreview || historyStatus === '恢复中...'}>恢复此版本</button>
            </div>
          </div>
        </div>
      )}

      {showSyncDialog && (
        <OfflineSyncDialog
          novelId={syncNovelId}
          onClose={() => setShowSyncDialog(false)}
        />
      )}

      {showImportPanel && (
        <ImportNovelPanel
          isOpen={showImportPanel}
          onClose={() => { setShowImportPanel(false); setInitialChapterScan(null); }}
          existingNovels={existingNovels}
          activeNovelId={activeNovelId}
          initialScan={initialChapterScan}
          onImportComplete={async (result) => {
            console.log('[App] import complete', result);
            if (result?.id) {
              await refreshActiveNovelState();
              return;
            }
            if (result?.chapters?.length > 0) {
              const chapters = result.chapters.map((ch, i) => ({
                id: `chapter-imported-${i}-${Date.now()}`,
                fileName: `${ch.title || `chapter${i + 1}`}.md`,
                content: ch.content || '',
              }));
              const newNovel = {
                volumes: [{
                  id: `volume-imported-${Date.now()}`,
                  name: '卷1',
                  sections: [{
                    id: `section-imported-${Date.now()}`,
                    name: '节1',
                    chapters,
                  }],
                }],
              };
              saveNovelTree(newNovel);
              setNovel(newNovel);
            }
          }}
          onEnterMergeMode={(importId, novelId) => {
            setMergePanel({ importId, novelId });
          }}
        />
      )}

      {mergePanel && (
        <ImportMergePanel
          importId={mergePanel.importId}
          novelId={mergePanel.novelId}
          onClose={() => setMergePanel(null)}
        />
      )}

      {/* Save toast notification */}
      {saveToast && (
        <div className="fixed bottom-4 right-4 z-[9999] animate-fade-in-up">
          <div className={`rounded px-3 py-2 text-xs shadow-lg border ${
            saveToast.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-900/80 text-emerald-200'
              : saveToast.type === 'warning'
                ? 'border-amber-500/30 bg-amber-900/80 text-amber-100'
                : 'border-rose-500/30 bg-rose-900/80 text-rose-200'
          }`}>
            {saveToast.message}
          </div>
        </div>
      )}

    </div>
  );
}

function ActivityBarItem({ icon, active, onClick, label }) {
    return (
        <div 
            onClick={onClick}
            className={`cursor-pointer p-3 w-full flex justify-center border-l-2 ${active ? 'border-white text-white' : 'border-transparent text-gray-500 hover:text-white'}`}
            title={label}
        >
            {icon}
        </div>
    )
}

function TabItem({ tabId, title, active, onClick, onClose, tabRef }) {
    return (
        <div
            ref={tabRef}
            onClick={onClick}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onClick?.(); }
            }}
            role="tab"
            aria-selected={active}
            aria-controls={`editor-tab-panel-${tabId}`}
            tabIndex={active ? 0 : -1}
            data-testid="editor-tab"
            data-tab-id={tabId}
            className={`px-3 py-1.5 min-w-[120px] flex items-center gap-2 border-r border-vscode-panel-border cursor-pointer text-sm ${active ? 'bg-vscode-editor-bg text-white border-t-2 border-t-blue-500' : 'bg-vscode-sidebar text-gray-400 hover:bg-[#2a2d2e]'}`}
        >
            <span className="truncate">{title}</span>
            {active && (
              <button
                type="button"
                className="ml-auto hover:bg-gray-600 rounded-full w-4 h-4 flex items-center justify-center text-xs"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose?.();
                }}
                aria-label={`Close ${title}`}
              >
                ×
              </button>
            )}
        </div>
    )
}

export default App;

function SettingsTabContent({ settingsId }) {
  switch (settingsId) {
    case 'language':
      return (
        <div className="h-full overflow-y-auto p-6">
          <LanguageSettings />
        </div>
      );
    case 'models':
      return (
        <div className="h-full overflow-hidden">
          <ProviderSettingsPanel />
        </div>
      );
    case 'storage':
      return (
        <div className="h-full overflow-y-auto p-6">
          <StorageSettings />
        </div>
      );
    case 'lan-remote':
      return (
        <div className="h-full overflow-y-auto p-6">
          <LanRemoteSettings />
        </div>
      );
    case 'search':
      return (
        <div className="h-full overflow-y-auto p-6">
          <SearchSettings />
        </div>
      );
    case 'skill':
      return (
        <div className="h-full overflow-y-auto p-6">
          <SkillSettings />
        </div>
      );
    default:
      return (
        <div className="flex items-center justify-center h-full text-gray-500 italic">
          未知设置: {settingsId}
        </div>
      );
  }
}
