'use strict';
// Identity decisions are model results; the host must not reinterpret names or IDs.
const assert=require('node:assert/strict');
const {attachEvidence}=require('../src/main/import/nativeAnalysis');
const {assignEntityIds}=require('../src/main/store/entityIdentity');
const cards=[{id:'doctor',name:'王明',background:'医生。'},{id:'fisher',name:'王明',background:'渔夫。'}];
assert.equal(assignEntityIds(cards.map(c=>attachEvidence(c,'王明医生。王明渔夫。'))).length,2);
const unified={id:'lin',name:'林月',aliases:['阿月'],background:'在港口工作；擅长辨认气味。'};
assert.equal(attachEvidence(unified,'').background,unified.background);
assert.equal(attachEvidence(unified,'')._analysisConflicts,undefined);
assert.deepEqual(Object.keys(require('../src/main/import/resultMerger')),['splitIntoChunks']);
console.log('PASS host preserves native identity and complementary fact decisions without mechanical merging');
