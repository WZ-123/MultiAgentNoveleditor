'use strict';
const assert=require('node:assert/strict');
const {createEvidenceReview}=require('../src/main/import/nativeEvidenceReview');
(async()=>{
 const base={name:'尼可·莱恩',sourceWork:'原神'},text='冯·莱卡恩是另一作品的角色。';
 const body={sources:[{id:'s',url:'https://example.org/profile',identityQuote:text}],sourceFacts:[{value:'尼可是银发狼执事。',evidence:[{sourceId:'s',quote:text}]}]};
 const evidence={blocks:[{id:'p',url:'https://example.org/profile',text}]};const review=createEvidenceReview(base);
 assert.ok(await review.inspect({text:JSON.stringify(body),webEvidence:evidence},0));
 body.verification={facts:[{index:0,status:'contradicted',reason:'逐字引文介绍另一角色，不能支持目标人物'}],reconciliation:[{index:0,disposition:'unsupported',reason:'主体不同'}]};
 assert.ok(await review.inspect({text:JSON.stringify(body),webEvidence:evidence},1),'exact quotation cannot bypass native subject verification');
 body.sourceFacts=[];body.unknownFields=['目标角色外貌无法由该页确认'];body.verification={facts:[],reconciliation:[{index:0,disposition:'unsupported',reason:'主体不同，保留未知'}]};
 assert.equal(await review.inspect({text:JSON.stringify(body),webEvidence:evidence},2),null);
 console.log('TEST_PASS native_subject_review_requires_repair_and_keeps_unknown');console.log('TEST_SUMMARY 1/1 passed, 0 failed');console.log('TEST_DONE');
})().catch(error=>{console.error(error);process.exitCode=1;});
