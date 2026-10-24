'use strict';

const { anchor, createEvidenceReview, authorTexts } = require('./nativeEvidenceReview');
const { FACT_STYLE } = require('./characterFactPolicy');

const { FIELDS, materialize } = require('./enrichmentProposals');

function researchPrompt(character, routing) {
  const existing = Object.fromEntries(Object.entries(character).filter(([key]) => !key.startsWith('_') || ['_importAuthorConstraints', '_importVerification'].includes(key)));
  return `联网核对并补全角色资料。应用已经确定搜索方向，请遵守这些方向，自主决定检索词、阅读页面、交叉核对和停止条件，不必逐站穷举。
搜索方向：${JSON.stringify(routing)}
既有角色资料及作者限制：${JSON.stringify(existing)}
实际联网核对角色与作品版本，自主检索、阅读和判断相关资料，优先官方/原作来源。
${FACT_STYLE}
返回带依据的事实条目，由你判断内容及归属。sourceFacts追加资料；发现原卡错误时用 corrections:[{field,previousValue,value,evidence}] 显式纠正，previousValue须等于该字段完整原值。纠正仅限原卡已有普通文本字段，身份、元数据和作者限制保持；同字段不能同时补充和纠正。未纠正的已有资料由应用保留，无需重复返回。
每项 sourceFacts 包含 value、evidence，可附 topic 和 field；卡片支持的文本字段为 ${FIELDS.join(', ')}，其他归属或未指定归属的内容会保留到背景。这是存储接口，不限定可提取的信息类别。
evidence 用 claim 说明对应事实，sourceId 引用 sources 中的 id，quote 保留逐字引文，location 提供来源定位（没有则留空）。只输出 JSON，资料用${routing.outputLanguage}，逐字引文和台词保留原语言：
{"sources":[{"id":"s1","url":"实际阅读的来源URL","title":"来源标题","identityStatus":"supported或unknown","identityQuote":"原文明示角色、作品或版本的引文","reason":"版本或主体的必要限定"}],"aliases":[{"value":"检索发现的原名","sourceId":"s1","quote":"原名与角色关系的逐字依据"}],"sourceFacts":[{"topic":"资料类别","field":"background","value":"一项有用事实及其限定","evidence":[{"claim":"对应事实","sourceId":"s1","quote":"逐字依据","location":"来源位置"}]}],"corrections":[],"skins":[],"unknownFields":[]}
`;
}

function prepareCandidate(character, routing, response) {
  const activity = response.researchActivity || (response.items || []).filter(item => ['webSearch', 'web_search', 'webSearchCall', 'web_search_call'].includes(item.type));
  if (!activity.length) throw new Error('Codex 未返回实际联网活动，不能将普通模型回答当作联网补全');
  const parsed = response.evidenceReview?.resolvedCandidate || JSON.parse(String(response.text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.sources) || !Array.isArray(parsed.sourceFacts)) throw new Error('原生联网补全未返回有效候选结构');
  const assembled = materialize(character, parsed);
  const sources = new Map();
  for (const source of parsed.sources) {
    if (!source || typeof source.id !== 'string' || source.id === 'existing') continue;
    let url;
    try { url = new URL(source.url); } catch { continue; }
    if (!['https:', 'http:'].includes(url.protocol)) continue;
    sources.set(source.id, { ...source, url: url.href });
  }
  const originals = authorTexts(character);
  const webSource = response.researchActivity ? 'native-search-tools' : 'codex-web-search';
  const proposed = {};
  const grouped = new Map();
  const citationsFor = (fact) => fact.evidence.map(citation => {
    const quote = typeof citation.quote === 'string' ? citation.quote : '';
    const support = { claim: typeof citation.claim === 'string' ? citation.claim : fact.value, location: typeof citation.location === 'string' ? citation.location : '' };
    if (citation.sourceId === 'existing') return { ...support, source: 'existing-character', title: '作者已有资料', characterId: character.id, quote, quoteExists: !!quote && originals.some(original => original.includes(quote)) };
    const source = sources.get(citation.sourceId);
    const block = anchor(quote, source?.url, response.webEvidence);
    return { ...support, source: webSource, url: source?.url || '', title: source?.title || '', quote, quoteExists: !!block, evidenceBlockId: block?.id, sourceId: citation.sourceId, sourceFound: !!source };
  });
  const sourceFacts = parsed.sourceFacts.map((fact, index) => {
    if (!fact || typeof fact.value !== 'string' || !fact.value.trim() || !Array.isArray(fact.evidence)) throw new Error(`原生联网事实 ${index + 1} 缺少有效内容或依据结构`);
    const field = FIELDS.includes(fact.field) ? fact.field : 'background';
    const value = fact.value.trim();
    const citations = citationsFor(fact);
    const entry = { ...fact, value, destination: field, index };
    const group = grouped.get(field) || [];
    group.push({ value, citations });
    grouped.set(field, group);
    return entry;
  });
  for (const [field, facts] of grouped) {
    const original = typeof character[field] === 'string' || Array.isArray(character[field]) ? character[field] : '';
    const originals = Array.isArray(original) ? original : [original];
    // Preserve the original byte-for-byte; every extracted fact has a destination.
    // Exact duplicate values may share one line, but their evidence is retained.
    const citations = facts.flatMap(fact => fact.citations);
    for (const [index, value] of originals.entries()) if (value) citations.unshift({ source: 'existing-character', title: '作者已有资料', characterId: character.id, claim: value, location: Array.isArray(original) ? `${field}[${index}]` : field, quote: typeof value === 'string' ? value : JSON.stringify(value), quoteExists: true });
    proposed[field] = [{ value: assembled.values[field], sources: citations, sourceStatus: 'candidate', supportStatus: 'unverified', subjectStatus: 'unverified', userDecision: 'pending' }];
  }
  for (const correction of parsed.corrections || []) {
    const citations = citationsFor(correction);
    if (citations.some(citation => !citation.quoteExists || citation.source !== 'existing-character' && !citation.sourceFound)) throw new Error(`纠正依据未绑定实际原文：${correction.field}`);
    proposed[correction.field] = [{ value: correction.value, previousValue: correction.previousValue, operation: 'replace', sources: citations, sourceStatus: 'candidate', supportStatus: 'unverified', subjectStatus: 'unverified', userDecision: 'pending' }];
  }
  const pages = [...sources.values()].map(source => ({ url: source.url, title: source.title, source: webSource,
    text: (response.webEvidence?.blocks || []).filter(block => block.url === source.url).map(block => block.text).join('\n'),
    identityAssessment: { status: source.identityStatus === 'supported' ? 'supported' : 'unknown', quote: source.identityQuote || '', reason: source.reason || '', authority: 'model-opinion', userDecision: 'pending' },
    aliasCandidates: (Array.isArray(parsed.aliases) ? parsed.aliases : []).filter(alias => alias.sourceId === source.id).map(alias => ({ value: alias.value, evidence: { status: 'unknown', value: alias.value, quote: alias.quote, url: source.url, authority: 'model-opinion', userDecision: 'pending' } })),
  }));
  const candidate = { ...character, _proposedFacts: proposed, _enrichmentStatus: 'partial', _enrichmentSource: response.researchActivity ? 'codex-native-search-tools' : 'codex-native-web-search',
    _enrichmentEvidence: { targetCharacter: character.name, targetWork: routing.work, routing, pages, sourceFacts, corrections: parsed.corrections || [], searchActivity: activity, modelId: response.modelId, sourceType: response.webEvidence?.sourceType || 'native-web-search-references', webEvidence: response.webEvidence, evidenceReview: response.evidenceReview,
      note: '逐字引文已绑定实际工具返回；支持关系和版本适用性经原生 Codex 核对，仍属于模型意见。作者引用来自原卡，分别保留。' },
    _enrichmentCompleteness: { verification: 'user-review-required', extractedFactCount: sourceFacts.length, mappedFactCount: sourceFacts.length, correctedFactCount: (parsed.corrections || []).length, unknownFields: parsed.unknownFields || [] },
  };
  if (Array.isArray(parsed.skins) && parsed.skins.length) candidate.skins = [...(character.skins || []), ...parsed.skins];
  return candidate;
}

async function researchCharacter(character, routing, { route, abortSignal, onProgress } = {}) {
  const service = require('../codex-runtime').getCodexSessionService();
  onProgress?.({ charName: character.name, status: 'searching', message: `Codex 按${routing.sphere}文化圈方向检索与核对资料` });
  const review = createEvidenceReview(character, onProgress);
  route ||= await require('../modelConfig').activeRoute();
  const researchTools = route.connection.kind === 'codexSubscription' ? undefined : require('./nativeResearchTools').createResearchTools(route, routing, abortSignal, entry => onProgress?.({charName:character.name,status:entry.tool==='search_web'?'searching':'fetching',message:entry.tool==='search_web'?`搜索：${entry.arguments.query}`:`读取：${entry.arguments.url}`}));
  const response = await service.runOneShot({ text: researchPrompt(character, routing), route, researchTools, readOnly: true, webSearch: true, purpose: 'import_extraction', abortSignal, inspectWebResult: review.inspect });
  if (!response.evidenceReview) throw new Error('原生网页证据核对未完成');
  const merged = prepareCandidate(character, routing, response);
  onProgress?.({ charName: character.name, status: 'review', message: 'Codex 已返回带来源的候选，等待审阅' });
  return { ch: character, merged, status: 'partial' };
}

module.exports = { researchCharacter, researchPrompt, prepareCandidate };
