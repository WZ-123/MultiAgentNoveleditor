'use strict';
// One host-owned contract for ordinary and roleplay prose, not a paragraph
// reformatter. Keep source facts intact; only reviewers diagnose actual prose.
const contract={version:3,postwriteProtocol:1,
 paragraphUnit:'叙事工作不是描写对象。同一感知、行动或心理展开可以经过多个人和物；换对象、句号或微动作不自动换段。新发话者、真正焦点变化和有效停顿可以分段，无句数、字数或长短段比例。',
 progression:'让下一处材料承接或改变尚在展开的注意、疑问、欲望、情绪或行动。不要每段都介绍一个对象、解释其意义并总结收尾；避免先下结论再逐项补例。通过材料次序、句法和反应承接，不靠添加于是或因此、删除空行或逗号焊接。允许有意的跳跃、留白和碎片体，以用户文体及有据文风为准。',
 voice:'共享声音契约：从style:memory的叙述者、文化交际和个人声音结论理解表达作用，结合触发情境、关系、情绪、适用范围及例外创造措辞。缺失或旧版资料不伪造依据。标准写作直接创作对白，无须小剧场；角色writer依据真实发言、打断、试探、失言及收回呈现转折，可概述和改写，但保留关键转折的听感与知情先后。文化惯例不等于个人信仰，不按地域套词，不以对白比例或标志词次数判断质量。',
 people:'按已有关系、各自目的、知识盲区及当时身体情绪写言行；不要让人物替作者报告设定或核验进度。人物可以冲动、不可靠、自利或退避，不替每个选择分析透全部动机和风险；有意含混可留给读者。初识不套成熟伴侣，成熟伴侣也不退回初识。',
 revision:'交稿前两遍复检：先通读语义推进、段落和人物回应，再核对事实、视角及相邻段句法。只修具体问题，不为证明自检而制造修改；不按段长或禁词表改文。沿原有落点收束，不补解释、金句或新悬念。局部修改服从选区。',
 evidence:'事实与本人见闻是素材；verificationNotes是宿主核验说明，不是人物见闻、内心话或必须呈现的句子。保留有意含混，不在正文解释自己遵守了哪些边界。'};
const version=require('node:crypto').createHash('sha256').update(JSON.stringify(contract)).digest('hex').slice(0,16);
const reviewInstructions='readingAssessment须独立于事实审查，逐目标章节通读跨段承接、情绪推进和人物声音；检查不同人物是否趋同为核实—汇报—等指示、无效自辩，以及旁白是否替每个选择讲圆动机和风险。真实的推诿可保留，不能将统一免责腔当成性格差异。observations用本版正文citationId定位：跨段问题引用前后段，段内或收尾问题可引一处；说明叙事关系、实际效果及改善目标，不指定逐句改法。有效短段、换人对白、有意跳跃和无需修改均可成立，不按空行数量、长段比例或禁词判定。若有previousDrafts，必须对照完整旧稿与当前正文：检查直接对白转报述是否抹去有作用的打断、试探、失言及收回，是否抹平人物声调、机械添加文化标志或改变真实交谈/知情先后。允许有效的间接引语；以具体引用说明保留或损失的阅读效果，不以完成修订或ready替代判断。decision=revise仅用于有正文依据且显著违背本次表达要求的问题；可选偏好用preference，证据不足用uncertain，不单独阻断。不要因事实正确、构思目标正确或已完成返修就判表达通过。';
function schema(citation){const obj=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});return obj({decision:{type:'string',enum:['ready','revise']},rationale:{type:'string'},observations:{type:'array',items:obj({dimension:{type:'string',enum:['continuity','emotion','voice','ending']},status:{type:'string',enum:['effective','problem','preference','uncertain']},evidence:{type:'array',minItems:1,items:citation},relationship:{type:'string'},goal:{type:'string'}})}});}
function validateAndProject(report,bundle){
 if(!bundle.craftVersion)return report;
 if(!bundle.targets.some(ref=>ref.startsWith('chapter:')&&bundle.sources.some(s=>s.resourceRef===ref&&s.content.trim())))return report;
 const a=report.readingAssessment;if(!a||!['ready','revise'].includes(a.decision)||!a.rationale?.trim()||!Array.isArray(a.observations))throw Error('reading_assessment_missing');
 const valid=new Set(bundle.targets.filter(ref=>ref.startsWith('chapter:')&&bundle.sources.some(s=>s.resourceRef===ref&&s.content.trim())));
 for(const o of a.observations){if(!['continuity','emotion','voice','ending'].includes(o.dimension)||!['effective','problem','preference','uncertain'].includes(o.status)||!o.relationship?.trim()||!o.evidence?.length||o.evidence.some(e=>!valid.has(e.resourceRef))||o.status==='problem'&&!o.goal?.trim())throw Error('reading_assessment_invalid_evidence');}
 for(const ref of valid)if(!a.observations.some(o=>o.evidence.some(e=>e.resourceRef===ref)))throw Error('reading_assessment_target_missing');
 const problems=a.observations.filter(o=>o.status==='problem');
 if(a.decision==='revise'&&!problems.length)throw Error('reading_assessment_revision_without_problem');
 if(a.decision==='revise')for(const o of problems)report.issues.push({affectedResourceRefs:[...new Set(o.evidence.map(e=>e.resourceRef))],category:'narrative_'+o.dimension,severity:'hard',contradiction:o.relationship+'\n改善目标：'+o.goal,evidence:o.evidence});
 return report;
}
function constrainRevisionRoute(raw){
 // A reading-only rejection cannot authorize changing the enacted facts.
 // Leave routes supported by a separate hard factual finding to the existing
 // protocol; the writer may still explicitly request a necessary replay.
 if(raw.revisionRoute?.target==='replay'&&
  (raw.readingAssessment?.decision==='revise'||raw.narrativeAssessment?.decision==='revise')&&
  !(raw.issues||[]).some(issue=>issue.severity==='hard'))raw.revisionRoute={target:'writer',fromRound:0,reason:'本版只有表达审查要求返修，没有改变演绎事实的硬问题；交原writer按引用改善。'};
 return raw;
}
module.exports={contract,version,reviewInstructions,schema,validateAndProject,constrainRevisionRoute};
