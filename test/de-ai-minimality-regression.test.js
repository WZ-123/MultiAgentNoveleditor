'use strict';
const assert = require('node:assert/strict');
async function runDeAiMinimalityRegressionTest() {
  const { assessDeAiMinimality: check } = await import('../src/services/deAiMinimality.mjs');
  for (const text of ['不是钥匙丢了，而是锁换了。', '“不是软弱，而是我的选择。”她想。']) {
    const result = check(text, text, { guidance: '保留这句准确的对比' });
    assert.equal(result.ok, true); assert.equal(result.semanticVerdict, 'not_assessed');
  }
  const quote = check('他说：我回来了。', '他说：“我回来了。”');
  assert.equal(quote.ok, true); assert.equal(quote.violations.length, 0); assert.ok(quote.signals.length);
  const additions = check('她笑了。', '月光落在她肩头，她仿佛终于明白了什么：“我已经等得太久。”');
  assert.equal(additions.ok, true); assert.ok(additions.signals.some(item => item.id === 'added_dialogue'));
  const original = '甲。\n\n乙。\n\n丙。';
  for (const guidance of ['不要合并段落', '有人说“合并段落”，我不同意', '请合并段落']) {
    const result = check(original, '甲。乙。丙。', { guidance });
    assert.equal(result.ok, false); assert.equal(result.metrics.allowParagraphMerge, false);
  }
  assert.equal(check(original, '甲。乙。丙。', { allowParagraphMerge: true }).ok, true);
  assert.equal(check('甲。\n\n乙。', '甲。乙。').ok, false);
  assert.equal(check('原文。', '').ok, false);
  assert.equal(check('她疲惫。', '她不是愤怒，而是疲惫。').violations.length, 0);
  console.log('de-ai-minimality: ok (signals, explicit structure, user style, negation and quotation)');
  return { total: 1, passed: 1, failed: 0 };
}
module.exports = { runDeAiMinimalityRegressionTest };
if (require.main === module) runDeAiMinimalityRegressionTest().catch(error => { console.error(error); process.exitCode = 1; });
