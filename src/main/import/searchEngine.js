'use strict';
// General web transports retain public results. Cultural preferences guide
// queries; native Codex owns character identity, source selection and reading.
const { networkFetch, networkFetchJson } = require('./networkFetch');
const FETCH_TIMEOUT_MS = {
  search: 12000,
  web: 15000,
};

function _preferEnSearch(context = {}) {
  return context.fanworkSphere === 'western-en' || context.fanworkSphere === 'global';
}

const WIKI_FETCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'application/json,text/plain,*/*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

async function _fetchMediaWikiJson(url, timeoutMs = FETCH_TIMEOUT_MS.search) {
  return networkFetchJson(url, {
    headers: WIKI_FETCH_HEADERS,
    timeout: timeoutMs,
    retries: 1,
  });
}

// Structural HTML/link decoding only. Relevance and identity are assessed later.
function decodeHtml(value) {
  return String(value || '').replace(/&(?:amp|quot|apos|lt|gt|#(?:x[0-9a-f]+|[0-9]+));/giu, (entity) => {
    const named = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>' };
    if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
    const number = entity[2].toLowerCase() === 'x' ? parseInt(entity.slice(3, -1), 16) : Number(entity.slice(2, -1));
    return Number.isInteger(number) && number >= 0 && number <= 0x10ffff ? String.fromCodePoint(number) : entity;
  });
}
function parseDuckDuckGoResults(html) {
  const anchors = [...String(html || '').matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/giu)];
  const rows = [];
  let current = null;
  for (const anchor of anchors) {
    const attrs = Object.fromEntries([...anchor[1].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)].map((m) => [m[1].toLowerCase(), decodeHtml(m[2] ?? m[3])]));
    const classes = (attrs.class || '').split(/\s+/u);
    const text = decodeHtml(anchor[2].replace(/<[^>]+>/gu, '')).trim();
    if (classes.includes('result__a')) {
      current = null;
      if (!attrs.href?.trim()) continue;
      try {
        let url = new URL(attrs.href, 'https://duckduckgo.com');
        if (url.hostname === 'duckduckgo.com' || url.hostname.endsWith('.duckduckgo.com')) url = new URL(url.searchParams.get('uddg'));
        if (!['https:', 'http:'].includes(url.protocol)) continue;
        current = { title: text, snippet: '', url: url.href, source: 'duckduckgo' }; rows.push(current);
      } catch { /* missing or invalid target is not a usable candidate */ }
    } else if (classes.includes('result__snippet') && current) current.snippet = text;
  }
  return rows.slice(0, 5);
}

async function searchSite(query, site, source, userRegionCode, context) {
  const results = await SOURCES.bing.search(`${query} site:${site}`, userRegionCode, context);
  return results.map(result => ({ ...result, source }));
}

const SOURCES = {
  moegirl: {
    id: 'moegirl', label: '萌娘百科',
    regions: ['zh-CN', 'zh-TW'],
    async search(query) {
      const url = `https://moegirl.icu/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=5`;
      const json = await _fetchMediaWikiJson(url, FETCH_TIMEOUT_MS.search);
      return (json?.query?.search || []).map((p) => ({
        title: p.title, snippet: (p.snippet || '').replace(/<[^>]+>/g, ''),
        url: `https://moegirl.icu/${encodeURIComponent(p.title)}`, source: 'moegirl',
      }));
    },
  },

  fandom: {
    id: 'fandom', label: 'Fandom Wiki',
    regions: ['en-US', 'zh-CN', 'zh-TW', '*'],
    async search(query, userRegionCode, context = {}) {
      return searchSite(query, 'fandom.com', 'fandom', userRegionCode, context);
    },
  },

  bangumi: {
    id: 'bangumi', label: 'Bangumi',
    regions: ['zh-CN', 'zh-TW', 'ja-JP', 'ko-KR'],
    async search(query, userRegionCode, context = {}) {
      return searchSite(query, 'bgm.tv', 'bangumi', userRegionCode, context);
    },
  },

  biligame: {
    id: 'biligame', label: 'Biligame Wiki',
    regions: ['zh-CN', 'zh-TW'],
    async search(query, userRegionCode, context = {}) {
      return searchSite(query, 'wiki.biligame.com', 'biligame', userRegionCode, context);
    },
  },

  bing: {
    id: 'bing', label: 'Bing 搜索',
    regions: ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', '*'],
    async search(query, _userRegionCode, context = {}) {
      const preferEn = _preferEnSearch(context);
      const language = context.searchLanguage || (preferEn ? 'en-US' : _userRegionCode || 'zh-CN');
      const host = language.startsWith('zh') ? 'cn.bing.com' : 'www.bing.com';
      const url = `https://${host}/search?q=${encodeURIComponent(query)}&setlang=${encodeURIComponent(language)}`;
      const res = await networkFetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept-Language': language,
        },
        timeout: 10000,
        signal: context.abortSignal ? AbortSignal.any([context.abortSignal,AbortSignal.timeout(10000)]) : undefined,
      });
      const html = await res.text();
      // Parse organic results from Bing HTML
      const results = [];
      // Bing result blocks: <li class="b_algo">...</li>
      const blockRe = /<li class="b_algo"[^>]*>([\s\S]*?)<\/li>/gi;
      let bm;
      while ((bm = blockRe.exec(html)) !== null) {
        const block = bm[1];
        const titleMatch = block.match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
        const snippetMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
        if (titleMatch) {
          let href;
          try {
            const target = new URL(decodeHtml(titleMatch[1]));
            if (!['https:', 'http:'].includes(target.protocol)) continue;
            href = target.href;
          } catch { continue; }
          results.push({
            title: titleMatch[2].replace(/<[^>]+>/g, '').trim(),
            snippet: (snippetMatch ? snippetMatch[1] : '').replace(/<[^>]+>/g, '').trim(),
            url: href,
            source: 'bing',
          });
        }
      }
      return results.slice(0, 5);
    },
  },

  wikipedia: {
    id: 'wikipedia', label: 'Wikipedia',
    regions: ['en-US', 'ja-JP', 'zh-CN', 'zh-TW', 'ko-KR', '*'],
    _lang(query, userLang) {
      const map = { 'zh-CN': 'zh', 'zh-TW': 'zh', 'ja-JP': 'ja', 'ko-KR': 'ko' };
      return map[userLang] || 'en';
    },
    async search(query, userLang, context = {}) {
      const langs = [];
      const ur = userLang || 'zh-CN';
      const western = context.fanworkSphere === 'western-en' || context.fanworkSphere === 'global';
      if (western) {
        langs.push('en');
        if (ur.startsWith('zh')) langs.push('zh');
      } else {
        const primary = this._lang(query, ur);
        langs.push(primary);
        if (primary !== 'zh') langs.push('zh');
        if (primary !== 'en') langs.push('en');
      }
      for (const lang of langs.filter((v, i, a) => a.indexOf(v) === i)) {
        try {
          const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=3&origin=*`;
          const json = await networkFetchJson(url, { timeout: 20000, retries: 2 });
          const hits = (json?.query?.search || []).map((p) => ({
            title: p.title, snippet: (p.snippet || '').replace(/<[^>]+>/g, ''),
            url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.title)}`, source: 'wikipedia',
          }));
          if (hits.length) return hits;
        } catch { /* try next lang */ }
      }
      return [];
    },
    async fetchPage(title, userLang) {
      const lang = userLang ? this._lang(null, userLang) : 'en';
      const langs = [lang, 'zh', 'en'].filter((v, i, a) => a.indexOf(v) === i);
      for (const lg of langs) {
        try {
          const url = `https://${lg}.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext&redirects=1&titles=${encodeURIComponent(title)}&format=json&origin=*`;
          const json = await networkFetchJson(url, { timeout: 20000, retries: 2 });
          const pages = json?.query?.pages || {};
          const extract = Object.values(pages)[0]?.extract || '';
          if (extract) return extract;
        } catch { /* next */ }
      }
      return '';
    },
  },

  duckduckgo: {
    id: 'duckduckgo', label: 'DuckDuckGo',
    regions: ['*'],
    async search(query) {
      const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
      const res = await networkFetch(url, { timeout: 10000 });
      if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
      return parseDuckDuckGoResults(await res.text());
    },
  },
};

// ── Cultural routing ─────────────────────────────────────────────

/**
 * Map user language code to cultural region.
 */
function userRegion(userLang) {
  if (!userLang) return 'en-US';
  if (userLang.startsWith('zh')) return 'zh-CN';
  if (userLang.startsWith('ja')) return 'ja-JP';
  if (userLang.startsWith('ko')) return 'ko-KR';
  return 'en-US';
}

/**
 * Determine source priority for a given cultural sphere and user language.
 * Returns ordered list of source ids.
 */
function sourcePriority(fanworkSphere, userLang) {
  // Map cultural sphere to preferred source order
  const sphereSources = {
    'east-asian-cn': ['biligame', 'bangumi', 'moegirl', 'bing', 'wikipedia'],
    'east-asian-jp': ['bangumi', 'moegirl', 'wikipedia', 'bing'],
    'east-asian-kr': ['wikipedia', 'bangumi', 'bing', 'moegirl'],
    'western-en': ['fandom', 'wikipedia', 'moegirl', 'bing'],
    'global': ['fandom', 'wikipedia', 'moegirl', 'bing'],
  };
  return sphereSources[fanworkSphere] || ['wikipedia'];
}

function _dedupeResults(results) {
  const seen = new Set();
  const out = [];
  for (const result of results || []) {
    const key = `${result?.url || ''}::${result?.title || ''}::${result?.snippet || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(result);
  }
  return out;
}

function _sortResultsBySourcePriority(results, sourceIds) {
  const order = new Map((sourceIds || []).map((id, index) => [id, index]));
  return [...(results || [])].sort((left, right) => {
    const leftRank = order.has(left?.source) ? order.get(left.source) : Number.MAX_SAFE_INTEGER;
    const rightRank = order.has(right?.source) ? order.get(right.source) : Number.MAX_SAFE_INTEGER;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return 0;
  });
}

function _sortSourceDetailsByPriority(sourceDetails, sourceIds) {
  const order = new Map((sourceIds || []).map((id, index) => [id, index]));
  return [...(sourceDetails || [])].sort((left, right) => {
    const leftRank = order.has(left?.source) ? order.get(left.source) : Number.MAX_SAFE_INTEGER;
    const rightRank = order.has(right?.source) ? order.get(right.source) : Number.MAX_SAFE_INTEGER;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return 0;
  });
}

function _normalizeFetchText(raw) {
  return String(raw || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--([\s\S]*?)-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function searchWeb({ query, userLang = 'zh-CN', preferredEngine = 'auto', fanworkSphere = 'global' }) {
  const trimmed = String(query || '').trim();
  if (!trimmed) return { results: [], errors: ['查询为空'], sourceDetails: [] };

  const ur = userRegion(userLang);
  let sourceIds;
  if (preferredEngine !== 'auto' && preferredEngine !== 'all') {
    sourceIds = [preferredEngine].filter((id) => SOURCES[id]);
    if (!sourceIds.includes('duckduckgo')) sourceIds.push('duckduckgo');
  } else if (preferredEngine === 'all') {
    sourceIds = Object.keys(SOURCES);
  } else {
    sourceIds = sourcePriority(fanworkSphere, userLang);
  }

  const allResults = [];
  const sourceDetails = [];
  const sourceMsgs = [];

  await Promise.allSettled(sourceIds.map(async (id) => {
    const src = SOURCES[id];
    if (!src?.search) return;
    try {
      const results = await src.search(trimmed, ur);
      const tagged = (results || []).map((result) => ({ ...result, source: result?.source || id }));
      allResults.push(...tagged);
      sourceDetails.push({
        source: id,
        sourceLabel: src.label,
        query: trimmed,
        count: tagged.length,
        topResults: tagged.slice(0, 5).map((result) => ({
          title: result.title || '',
          snippet: result.snippet || '',
          url: result.url || '',
        })),
      });
      sourceMsgs.push(`${src.label}: ${tagged.length}条`);
    } catch (err) {
      sourceDetails.push({ source: id, sourceLabel: src.label, query: trimmed, count: 0, error: err.message || 'unknown' });
      sourceMsgs.push(`${src.label}: 错误(${err.message || 'unknown'})`);
    }
  }));

  // Last-resort fallback: DuckDuckGo only if primary sources returned nothing
  if (allResults.length === 0 && preferredEngine === 'auto') {
    try {
      const ddResults = await SOURCES.duckduckgo.search(trimmed, ur);
      const tagged = (ddResults || []).map((r) => ({ ...r, source: 'duckduckgo' }));
      allResults.push(...tagged);
      sourceDetails.push({
        source: 'duckduckgo',
        sourceLabel: SOURCES.duckduckgo.label,
        query: trimmed,
        count: tagged.length,
        topResults: tagged.slice(0, 5).map((r) => ({ title: r.title || '', snippet: r.snippet || '', url: r.url || '' })),
      });
      sourceMsgs.push(`${SOURCES.duckduckgo.label}: ${tagged.length}条 (last-resort fallback)`);
    } catch (err) {
      sourceDetails.push({ source: 'duckduckgo', sourceLabel: SOURCES.duckduckgo.label, query: trimmed, count: 0, error: err.message || 'unknown' });
      sourceMsgs.push(`${SOURCES.duckduckgo.label}: 错误(${err.message || 'unknown'})`);
    }
  }

  return {
    results: _sortResultsBySourcePriority(_dedupeResults(allResults), sourceIds),
    errors: sourceMsgs,
    sourceDetails: _sortSourceDetailsByPriority(sourceDetails, sourceIds),
  };
}

async function fetchWebPage(url, { maxChars = 12000, abortSignal } = {}) {
  const target = String(url || '').trim();
  if (!target) throw new Error('url is required');
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    throw new Error(`invalid url: ${target}`);
  }
  if (!/^https?:$/i.test(parsed.protocol)) {
    throw new Error(`unsupported protocol: ${parsed.protocol}`);
  }

  const res = await networkFetch(parsed.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    timeout: FETCH_TIMEOUT_MS.web,
    signal: abortSignal ? AbortSignal.any([abortSignal,AbortSignal.timeout(FETCH_TIMEOUT_MS.web)]) : undefined,
  });
  const raw = await res.text();
  const contentType = res.headers.get('content-type') || '';
  const isMarkup = /html|xml/i.test(contentType) || /^\s*</.test(raw);
  const text = isMarkup ? _normalizeFetchText(raw) : String(raw || '').trim();

  return {
    url: parsed.toString(),
    ok: res.ok,
    status: res.status,
    contentType,
    text: text.slice(0, Math.max(256, Number(maxChars) || 12000)),
  };
}

module.exports = {
  searchWeb,
  fetchWebPage,
  SOURCES,
  sourcePriority,
  userRegion,
  parseDuckDuckGoResults,
};
