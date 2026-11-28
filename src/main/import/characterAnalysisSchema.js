'use strict';
// Native structured output keeps large character patches valid JSON. Evidence and
// identity decisions still undergo the same source/host checks and human review.
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const array=items=>({type:'array',items});
const string={type:'string'},integer={type:'integer'},nullableString={anyOf:[string,{type:'null'}]};
const ranges=array(array(integer)),evidence=object({ranges});
const fields=['name','aliases','gender','age','role','appearance','personality','background','quotes','relationships','storyArc','protagonist','sourceWork','originalName'];
const cardEvidence=object(Object.fromEntries(fields.map(name=>[name,evidence])));
const relationship=object({with:string,type:string});
const card=object({id:string,...Object.fromEntries(fields.map(name=>[name,name==='aliases'?array(string):name==='relationships'?array(relationship):name==='protagonist'?{anyOf:[{type:'boolean'},{type:'null'}]}:string])),evidence:cardEvidence});
const value={anyOf:[string,integer,{type:'boolean'},{type:'null'},array(string),array(integer),ranges,array(relationship),evidence,cardEvidence,card]};
const schema=object({data:{anyOf:[array(card),{type:'null'}]},dataUpdates:array(object({entityId:nullableString,path:array({anyOf:[string,integer]}),value})),dataMerges:array(object({fromId:string,intoId:string,evidence})),chapterCoverage:array(object({regionId:string,entityIds:array(string),evidence,notes:string})),distinctIdentities:array(object({entityIds:array(string),evidence,notes:string})),authorConstraints:array(string),verification:object({status:{type:'string',enum:['supported','unresolved']},sourceChecked:{type:'boolean'},notes:string})});
module.exports={schema};
