'use strict';
const { materialize } = require('./enrichmentProposals');

function authorTexts(character) {
  const texts = [];
  const visit = value => {
    if (typeof value === 'string') texts.push(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  Object.entries(character).filter(([key]) => !key.startsWith('_') || key === '_importAuthorConstraints').forEach(([,value]) => visit(value));
  return texts;
}
function parseCandidate(text) {
  return JSON.parse(String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
}
function anchor(quote, url, evidence) {
  if (typeof quote !== 'string' || !quote) return null;
  let normalizedUrl;
  if (url) { try { normalizedUrl = new URL(url).href; } catch { return null; } }
  return (evidence?.blocks || []).find(block => block.text.includes(quote) && (!url || (block.url ? block.url === normalizedUrl : block.text.includes(url)))) || null;
}
function checkAnchors(candidate, evidence, character) {
  const issues = [];
  const sources = new Map((candidate.sources || []).map(source => [source.id, source]));
  const originals = authorTexts(character);
  const check = (citation, location) => {
    const source = sources.get(citation.sourceId);
    const exists = citation.sourceId === 'existing'
      ? typeof citation.quote === 'string' && !!citation.quote && originals.some(value => value.includes(citation.quote))
      : source && anchor(citation.quote, source.url, evidence);
    if (!exists) issues.push({ location, quote: citation.quote, sourceId: citation.sourceId, problem: '引文未逐字出现在该来源的工具返回中' });
  };
  (candidate.sourceFacts || []).forEach((fact,index) => {
    if (!fact.evidence?.length) issues.push({location:`sourceFacts[${index}]`,problem:'缺少事实依据'});
    (fact.evidence || []).forEach((citation,i) => check(citation,`sourceFacts[${index}].evidence[${i}]`));
  });
  (candidate.corrections || []).forEach((fact,index) => {
    if (!fact.evidence?.length) issues.push({location:`corrections[${index}]`,problem:'缺少纠正依据'});
    (fact.evidence || []).forEach((citation,i) => check(citation,`corrections[${index}].evidence[${i}]`));
  });
  (candidate.skins || []).forEach((skin,index) => {
    if (!skin.evidence?.length) issues.push({location:`skins[${index}]`,problem:'缺少形态资料的事实依据'});
    (skin.evidence || []).forEach((citation,i) => check(citation,`skins[${index}].evidence[${i}]`));
  });
  (candidate.sources || []).forEach(source => check({sourceId:source.id,quote:source.identityQuote},`sources.${source.id}.identityQuote`));
  (candidate.aliases || []).forEach((alias,index) => check(alias,`aliases[${index}]`));
  return issues;
}
function createEvidenceReview(character, onProgress) {
  const rounds = [];
  let initialFacts;
  const correctionDraft = new Map();
  const bindingFor = (correction, sources) => JSON.stringify(correction.evidence.map(citation => ({ sourceId: citation.sourceId, url: sources.find(source => source.id === citation.sourceId)?.url || null })));
  return {
    rounds,
    async inspect(response, attempt) {
      let candidate;
      try { candidate = parseCandidate(response.text); } catch {
        rounds.push({turnId:response.turnId,rawText:response.text,error:'invalid-json'});
        return '上一轮返回不是有效 JSON。请返回完整的角色资料 JSON，不要省略事实或依据。';
      }
      if (!Array.isArray(candidate.sourceFacts) || !Array.isArray(candidate.sources)) { rounds.push({turnId:response.turnId,rawText:response.text,candidate,error:'invalid-envelope'}); return '请返回完整的 sources、sourceFacts 结构及依据。'; }
      if (!initialFacts) initialFacts = candidate.sourceFacts;
      const rawCandidate = structuredClone(candidate);
      try {
        // Corrections are operations on the original card, not a new base card.
        // A repair of an unrelated citation must not undo an earlier operation.
        if (candidate.retractCorrections !== undefined && !Array.isArray(candidate.retractCorrections)) throw new Error('retractCorrections必须是字段名数组');
        for (const field of candidate.retractCorrections || []) {
          if (typeof field !== 'string' || !correctionDraft.has(field) || candidate.corrections?.some(correction => correction.field === field)) throw new Error('撤回纠正必须明确指向既有草稿字段，不能同时重写');
        }
        materialize(character, candidate);
      } catch (error) { rounds.push({turnId:response.turnId,rawCandidate,error:error.message}); return `候选结构错误：${error.message}。请修正并返回同一资料接口的完整JSON。`; }
      const effective = new Map(correctionDraft);
      for (const field of candidate.retractCorrections || []) effective.delete(field);
      for (const [index, correction] of (candidate.corrections || []).entries()) effective.set(correction.field, {
        correction, opinion: Array.isArray(candidate.verification?.corrections) ? candidate.verification.corrections.find(check => check.index === index) : undefined, binding: bindingFor(correction, candidate.sources), turnId: response.turnId,
      });
      candidate.corrections = [...effective.values()].map(entry => entry.correction);
      if (candidate.verification) candidate.verification = { ...candidate.verification, corrections: [...effective.values()].map((entry, index) => entry.binding === bindingFor(entry.correction, candidate.sources) && entry.opinion ? { ...entry.opinion, index } : { index, status: 'unknown', reason: '纠正依据或核对未完成' }) };
      let assembled;
      try { assembled = materialize(character, candidate); }
      catch (error) { rounds.push({turnId:response.turnId,rawCandidate,error:error.message}); return `候选结构错误：${error.message}。请修正并返回同一资料接口的完整JSON。`; }
      const issues = checkAnchors(candidate, response.webEvidence, character);
      const review = candidate.verification;
      const checks = review?.facts;
      const reviewed = Array.isArray(checks) && checks.length === candidate.sourceFacts.length && candidate.sourceFacts.every((_,index) => checks.filter(check => check.index === index && check.status === 'supported' && typeof check.reason === 'string' && check.reason.trim()).length === 1);
      const skinsReviewed = !(candidate.skins || []).length || Array.isArray(review?.skins) && review.skins.length === candidate.skins.length && candidate.skins.every((_,index) => review.skins.filter(check => check.index === index && check.status === 'supported' && check.reason).length === 1);
      const correctionsReviewed = !(candidate.corrections || []).length || Array.isArray(review?.corrections) && review.corrections.length === candidate.corrections.length && candidate.corrections.every((_,index) => review.corrections.filter(check => check.index === index && check.status === 'supported' && typeof check.reason === 'string' && check.reason.trim()).length === 1);
      const profile = Object.fromEntries(Object.entries(assembled.profile).filter(([key])=>!key.startsWith('_') || ['_importAuthorConstraints', '_importVerification'].includes(key)));
      rounds.push({turnId:response.turnId,rawCandidate,candidate,profile,anchorIssues:issues,reviewed,skinsReviewed,correctionsReviewed});
      // Retain only structurally valid, anchored and supported operations. Raw
      // and resolved candidates both stay in the audit for exact reconstruction.
      for (const field of candidate.retractCorrections || []) correctionDraft.delete(field);
      for (const [index, correction] of candidate.corrections.entries()) {
        const opinion = candidate.verification?.corrections?.find(check => check.index === index);
        if (opinion?.status === 'supported' && typeof opinion.reason === 'string' && opinion.reason.trim() && !issues.some(issue => issue.location.startsWith(`corrections[${index}]`))) correctionDraft.set(correction.field, { correction, opinion, binding: bindingFor(correction, candidate.sources), turnId: response.turnId });
      }
      if (attempt > 0 && !issues.length && reviewed && skinsReviewed && correctionsReviewed) {
        response.evidenceReview = { authority:'native-codex-review', rounds, initialFacts, resolvedCandidate:candidate, final:review };
        return null;
      }
      onProgress?.({charName:character.name,status:'searching',message:'Codex 正在核对候选与网页依据，修正不受支持的内容'});
      return `请核对以下实际拼装后的完整角色资料与本会话已读网页：事实支持、主体和版本、作者范围、旧新内容的一致性及有效信息遗漏。必要时查证并修正sourceFacts或用corrections纠正原卡错误，保留作者限制与有效资料。核对反馈：${JSON.stringify({anchorIssues:issues,...(!reviewed?{facts:'尚缺逐项事实核对及依据'}:{}),...(!skinsReviewed?{skins:'尚缺逐项形态核对及依据'}:{}),...(!correctionsReviewed?{corrections:'尚缺逐项纠正核对及依据'}:{})})}。
返回同一资料JSON及verification；facts、corrections、skins分别核对对应条目，格式为{index,status:"supported",reason:"依据及版本适用性"}。已有纠正草稿会保留，corrections为空表示没有新增更正；需撤回时用retractCorrections:[字段名]。notes说明必要修正或未决事项，不能确定的资料放unknownFields。宿主只检查结构、原值及逐字引文，不替代理解。
实际拼装后的完整资料：${JSON.stringify(profile)}`;
    },
  };
}
module.exports = { parseCandidate, anchor, checkAnchors, createEvidenceReview, authorTexts };
