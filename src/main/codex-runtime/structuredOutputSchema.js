'use strict';
const VERSION=2;
const strictObject=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const arrayOf=items=>({type:'array',items});
// Runtime reference membership remains authoritative in the caller's ORIGINAL
// schema. Avoid compiling a new wire grammar for each random event/binding ID.
const volatile=/(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{64}\b)/iu;
function forRoute(schema,route){
 if(promptMode(schema,route))return undefined;
 if(!schema||route?.outputSchemaPolicy!==1)return schema;
 const result=structuredClone(schema);
 function visit(value){
  if(!value||typeof value!=='object')return;
  if(Array.isArray(value)){for(const item of value)visit(item);return;}
  if(Array.isArray(value.enum)&&value.enum.some(item=>typeof item==='string'&&volatile.test(item)))delete value.enum;
  for(const item of Object.values(value))visit(item);
 }
 visit(result);return result;
}
function references(schema){
 const result=[];
 function visit(value,path){
  if(!value||typeof value!=='object')return;
  if(Array.isArray(value.enum)&&value.enum.some(item=>typeof item==='string'&&volatile.test(item)))result.push({path,allowedValues:value.enum});
  for(const [key,child]of Object.entries(value.properties||{}))visit(child,path+'.'+key);
  if(value.items)visit(value.items,path+'[]');
 }
 visit(schema,'$');return result;
}
function referenceErrors(value,schema,path='$'){
 const errors=[];
 if(schema?.enum?.some(item=>typeof item==='string'&&volatile.test(item))&&!schema.enum.includes(value))errors.push({path,value,allowedValues:schema.enum});
 if(value&&typeof value==='object'&&!Array.isArray(value))for(const [key,child]of Object.entries(schema?.properties||{}))errors.push(...referenceErrors(value[key],child,path+'.'+key));
 if(Array.isArray(value))value.forEach((child,i)=>errors.push(...referenceErrors(child,schema?.items,path+'['+i+']')));
 return errors;
}
const keywords=new Set(['type','properties','required','additionalProperties','items','enum','minItems','maxItems','minimum','maximum','minLength','maxLength','pattern','description','title']);
function supported(schema){
 if(!schema||typeof schema!=='object'||!['object','array','string','integer','number','boolean','null'].includes(schema.type)||Object.keys(schema).some(k=>!keywords.has(k)))return false;
 if(schema.additionalProperties!==undefined&&typeof schema.additionalProperties!=='boolean')return false;
 return Object.values(schema.properties||{}).every(supported)&&(!schema.items||supported(schema.items));
}
function promptMode(schema,route){return route?.outputSchemaPolicy===VERSION&&supported(schema);}
function shapeErrors(value,schema,path='$'){
 const errors=[],add=error=>errors.push({path,error});
 const type=schema.type,valid=type==='object'?value!==null&&typeof value==='object'&&!Array.isArray(value):type==='array'?Array.isArray(value):type==='integer'?Number.isSafeInteger(value):type==='number'?typeof value==='number'&&Number.isFinite(value):type==='null'?value===null:typeof value===type;
 if(!valid){add('expected '+type);return errors;}
 if(schema.enum&&!schema.enum.some(item=>JSON.stringify(item)===JSON.stringify(value)))errors.push({path,error:'invalid enum',allowedValues:schema.enum});
 if(type==='object'){
  for(const key of schema.required||[])if(!Object.hasOwn(value,key))errors.push({path:path+'.'+key,error:'required field missing'});
  for(const [key,child]of Object.entries(value))if(schema.properties?.[key])errors.push(...shapeErrors(child,schema.properties[key],path+'.'+key));else if(schema.additionalProperties===false)errors.push({path:path+'.'+key,error:'extra field denied'});
 }else if(type==='array'){
  if(schema.minItems!=null&&value.length<schema.minItems||schema.maxItems!=null&&value.length>schema.maxItems)add('array length outside contract');
  if(schema.items)value.forEach((child,i)=>errors.push(...shapeErrors(child,schema.items,path+'['+i+']')));
 }else if(type==='integer'||type==='number'){
  if(schema.minimum!=null&&value<schema.minimum||schema.maximum!=null&&value>schema.maximum)add('number outside contract');
 }else if(type==='string'){
  if(schema.minLength!=null&&[...value].length<schema.minLength||schema.maxLength!=null&&[...value].length>schema.maxLength)add('string length outside contract');
  if(schema.pattern&&!new RegExp(schema.pattern,'u').test(value))add('string pattern mismatch');
 }
 return errors;
}
module.exports={VERSION,strictObject,arrayOf,forRoute,references,referenceErrors,promptMode,shapeErrors};
