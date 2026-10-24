'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const protocol=require('../src/main/codex-runtime/roleplayProtocol');
test('source rejection identifies the exact node and rejected text without accepting paraphrase',()=>{
 const node={id:'friend-boundary',goal:'设立朋友边界',mandatory:true,origin:'user',sourceQuote:'姑娘提出只做朋友',dependencies:[],completionCriteria:'实际说出朋友边界'};
 assert.throws(()=>protocol.validatePlan([node],['她提出只做朋友']),error=>{assert.equal(error.code,'roleplay_plot_invalid');assert.deepEqual(error.details.invalidNode,{id:node.id,sourceQuote:node.sourceQuote});assert.equal(error.details.source,'request');return true;});
 protocol.validatePlan([{...node,sourceQuote:'她提出只做朋友'}],['她提出只做朋友']);
});
