'use strict';
// Source partitions locate coverage. They never identify/merge people or rank facts.
const {checkFieldEvidence}=require('./fieldEvidence');
const protocol={version:1,minimumCharacters:50000};
function regions(source){
 const lines=source.split('\n'),labels=[];
 for(const [index,line]of lines.entries()){const match=line.match(/^【来源章节：([^】]+)】$/u);if(match)labels.push({id:match[1],startLine:index+1});}
 if(!labels.length){let offset=0;for(const [index,chapter]of require('./fileParser').splitIntoChapters(source).entries()){labels.push({id:'section-'+(index+1),startLine:source.slice(0,offset).split('\n').length});offset+=chapter.content.length;}}
 return labels.map((row,index)=>({...row,endLine:(labels[index+1]?.startLine||lines.length+1)-1}));
}
function issues(coverage,data,source,partitions=regions(source)){
 if(!Array.isArray(coverage)||coverage.length!==partitions.length)return ['人物完整性核对必须逐一覆盖全部来源分区'];
 const ids=new Set(data.map(p=>p.id)),seen=new Set(),errors=[];
 for(const row of coverage){
  const region=partitions.find(p=>p.id===row?.regionId);
  if(!region||seen.has(row.regionId)){errors.push('人物完整性分区未知或重复');continue;}seen.add(row.regionId);
  if(!Array.isArray(row.entityIds)||row.entityIds.some(id=>!ids.has(id))||new Set(row.entityIds).size!==row.entityIds.length)errors.push(row.regionId+' 引用尚未采集或重复的人物ID');
  if(typeof row.notes!=='string'||!row.notes.trim()||!Array.isArray(row.evidence?.ranges)||!row.evidence.ranges.length||row.evidence.ranges.some(([a,b])=>a<region.startLine||b>region.endLine)||!checkFieldEvidence(row.evidence,source).quoteExists)errors.push(row.regionId+' 缺少本分区内可定位的核对依据与说明');
 }
 return errors;
}
const instructions='本阶段专门核对人物遗漏，不只再次纠正已有主人公字段。按regions顺序逐区读取source.txt，核对该区实际出现、可区分身份的全部具名人物是否已经在candidate.txt的data中，包括丫鬟、家人、旁支、亲友及重要配角；不因人物多或表达简洁只保留少数主要人物。同人别名归并，同名异人区分，人物提及或梦中预示不能虚构成已发生经历。遗漏者用dataUpdates在data数组末尾从现有长度起连续追加完整人物及每个非空字段的原文证据；其他有效字段不删除。更新path直接以data数组为基准：[下标,字段]或[追加下标]，不要加data前缀。返回chapterCoverage:[{regionId:regions实际id,entityIds:[该区实际提及并已经进入data的全部人物id],evidence:{ranges:[[该区内原文行,原文行],...]},notes:"身份归并、遗漏补全及未决限定的简短结论"}]，逐区完整交付，不能只列看过的几个分区或用笼统“已读全文”代替。原文不足的资料留空，不能补造卡片或按预训练记忆填充。';
module.exports={protocol,regions,issues,instructions};
