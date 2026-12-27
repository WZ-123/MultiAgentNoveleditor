'use strict';
// Identity decisions are model results; the host must not reinterpret names or IDs.
const assert=require('node:assert/strict');
const {attachEvidence, mergeIdentities, identityIssues}=require('../src/main/import/nativeAnalysis');
const {assignEntityIds}=require('../src/main/store/entityIdentity');
const cards=[{id:'doctor',name:'王明',background:'医生。'},{id:'fisher',name:'王明',background:'渔夫。'}];
assert.equal(assignEntityIds(cards.map(c=>attachEvidence(c,'王明医生。王明渔夫。'))).length,2);
const unified={id:'lin',name:'林月',aliases:['阿月'],background:'在港口工作；擅长辨认气味。'};
assert.equal(attachEvidence(unified,'').background,unified.background);
assert.equal(attachEvidence(unified,'')._analysisConflicts,undefined);
const source = '王明医生与同名的渔夫王明一起出海。';
assert.deepEqual(mergeIdentities(cards, [], source), cards);
assert.throws(() => mergeIdentities(cards, [
  { fromId: 'doctor', intoId: 'fisher', evidence: { quote: '两人其实是同一人' } },
], source), /原文依据/);
assert.ok(identityIssues(cards, [], source).length);
assert.deepEqual(identityIssues(cards, [
  { entityIds: ['doctor', 'fisher'], notes: '同名不同人', evidence: { quote: source } },
], source), []);
console.log('PASS host preserves native identity and complementary fact decisions without mechanical merging');
