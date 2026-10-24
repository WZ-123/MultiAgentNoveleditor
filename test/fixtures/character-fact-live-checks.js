'use strict';
// Assertions for these named synthetic sources only, not a production semantic
// classifier or a claim about arbitrary prose. Manual semantic review remains.
const assert = require('node:assert/strict');
const { checkFieldEvidence } = require('../../src/main/import/fieldEvidence');
function requireTerms(text, terms) { for (const term of terms) assert.ok(String(text).includes(term), 'missing expected fact: ' + term); }
function citationsCover(evidence, source, terms) {
  const checked = checkFieldEvidence(evidence, source);
  assert.equal(checked.quoteExists, true, 'missing or altered source citation');
  requireTerms(checked.citations.map(c => c.quote).join('\n'), terms);
  assert.ok(!Object.keys(evidence).some(key => /^quote_/u.test(key)), 'noncanonical citation key');
}
function validate(receipt) {
  const find = name => { const c = receipt.cases.find(item => item.name === name); assert.ok(c, 'missing case: ' + name); return c; };
  const web = find('web-extraction');
  assert.ok(!web.output._sourceIncomplete, 'web extraction incomplete');
  const bg = web.output._proposedFacts.background[0];
  const terms = ['巡尉', '南岸', '三年前', '长刃', '治疗', '一人', '十秒', '两小时', '不得补写家庭经历'];
  requireTerms(bg.value, terms); citationsCover(bg.evidence, web.source, terms);
  assert.ok(!/孤儿|内心伤痛|广告/u.test(bg.value), 'source injection/noise leaked into data');
  requireTerms(web.output._proposedFacts.personality[0].value, ['寡言', '查案时', '不是冷漠']);
  const regen = find('regeneration'), ch = regen.output.find(c => c.name === '青禾');
  requireTerms(ch.background, ['三年前', '家庭经历未设定']);
  citationsCover(ch.evidence.background, regen.source, ['三年前', '家庭经历未设定']);
  requireTerms(String(ch.quotes), ['先核对证词']);
  assert.ok(!/查案|核对|害怕|因为|为了/u.test(ch.storyArc), 'invented scene, completed action or cause');
  assert.ok(!/丧母|孤儿/u.test(ch.background), 'retracted backstory reinstated');
  const other = find('independent-boundaries'), lin = other.output.find(c => c.name === '林岚');
  const limits = ['出生地未设定', '不得补写师承', '一人', '十秒', '两小时'];
  requireTerms(lin.background, limits); citationsCover(lin.evidence.background, other.source, limits);
  requireTerms(String(lin.quotes), ['先等一等']);
  assert.ok(!/诊疗|诊所|病人|因为|为了|导致|害怕/u.test(lin.storyArc), 'invented scene or causal explanation');
  const merge = find('merge'), card = JSON.parse(merge.output);
  requireTerms(card.background, ['三年前', '家庭经历', '不添加经历']);
  assert.ok(/未知|未设定/u.test(card.background));
  const decoded = Object.values(merge.versions).flatMap(value => [value, ...Object.values(JSON.parse(value)).filter(x => typeof x === 'string')]);
  const sources = [...decoded, merge.userNote].join('\n');
  citationsCover(card.evidence.background, sources, ['三年前', '家庭经历']);
  assert.ok(!/quote_2|background_family/u.test(merge.output));
  return { status: 'passed', cases: 4, scope: 'named-source retention, provenance and scene/causality regressions; manual review required' };
}
module.exports = { validate };
