'use strict';
const assert = require('node:assert/strict');
const merger = require('../src/main/import/resultMerger');
const detector = require('../src/main/import/conflictDetector');
const enricher = require('../src/main/import/characterEnricher');
const sphere = require('../src/main/import/culturalSphere');
async function run() {
  const people = [{ id: 'doctor', name: '王明', role: '医生' }, { id: 'fisher', name: '王明', role: '渔夫' }];
  assert.equal(require('../src/main/store/entityIdentity').assignEntityIds(people).length, 2);
  assert.equal(merger.mergeCharacters, undefined, 'host no longer decides semantic identity');
  assert.equal(detector.gradeWorldConflict('同一个世界', '同一个世界'), null);
  assert.deepEqual(detector.gradeStyleConflict('同一文风', '同一文风'), []);
  assert.equal(detector.gradeCharacterConflict({ id: 'a', gender: '女' }, { id: 'a', gender: '女性' }).semanticStatus, 'unverified');
  assert.equal(detector.gradePlacesConflict([{ name: '港口', description: '共同前缀'.repeat(30) + '允许通行' }], [{ name: '港口', description: '共同前缀'.repeat(30) + '禁止通行' }]).length, 1);
  assert.equal(enricher._validateCompleteness,undefined,'fixed field completeness no longer controls research');
  for (const text of ['她不是红发，而是黑发。','乙说：“她是红发。”但这是假话。','乙是红发，甲是黑发。']) {
    const result=require('./fixtures/native-web-candidate').candidate({name:'甲'},{hairColor:{value:'红发',quotes:[text]}},text);
    assert.equal(result.hairColor,undefined);
    assert.equal(result._proposedFacts.hairColor[0].supportStatus,'unverified');
    assert.equal(result._proposedFacts.hairColor[0].sources[0].quoteExists,true);
  }
  assert.equal(sphere.lookupKnown('原'), null);
  assert.equal(sphere.lookupKnown('这不是原神'), null);
  assert.equal(sphere.lookupKnown('原神'), 'east-asian-cn');
  const registered = await sphere.detectSphere('原神'); assert.equal(registered.source, 'registry'); assert.equal(registered.originStatus, 'unverified');
  console.log('TEST_PASS identity, byte differences, unknown fields, negation/quotation/multiple subjects and exact cultural routing (deterministic fixture only)');
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
