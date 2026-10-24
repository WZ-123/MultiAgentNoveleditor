'use strict';
// Transport fixture: semantic opinions are supplied by the test, never inferred.
const {prepareCandidate} = require('../../src/main/import/nativeCharacterResearch');
function candidate(base, fields, text = '', skins = []) {
  const url='https://example.invalid/profile';
  const facts=Object.entries(fields).map(([field,entry])=>({field,value:typeof entry==='string'?entry:entry.value,evidence:(typeof entry==='string'?[entry]:entry.quotes).map(quote=>({sourceId:'s',quote}))}));
  return prepareCandidate(base,{}, {researchActivity:[{type:'pageFetch',url}],webEvidence:{sourceType:'native-search-tools',blocks:[{id:'page',url,text:url+'\n'+text}]},text:JSON.stringify({sources:[{id:'s',url,title:'fixture',identityStatus:'supported',identityQuote:text.slice(0,8)}],sourceFacts:facts,skins})});
}
function researchTools(pageProvider) {
  const activity=[],blocks=[];
  return {
    definitions:['search_web','fetch_web'].map(name=>({type:'function',name,inputSchema:{type:'object'}})),
    activity,evidence:()=>({sourceType:'native-search-tools',blocks:structuredClone(blocks)}),close(){},
    async execute(tool,args) {
      const page=await pageProvider(tool,args);
      const result=tool==='search_web'?{results:[{url:page.url,title:page.title}]}:{url:page.url,title:page.title,content:page.text};
      activity.push({type:tool==='search_web'?'webSearch':'pageFetch',tool,arguments:args,success:true,result});
      if(tool==='fetch_web')blocks.push({id:'web-'+blocks.length,url:new URL(args.url).href,text:page.text,sha256:require('node:crypto').createHash('sha256').update(page.text).digest('hex')});
      return result;
    },
  };
}
async function completeResearch(request, fields, skins = []) {
  const tools=request.researchTools;
  if(!tools)throw Error('native fixture requires dynamic research tools');
  const found=await tools.execute('search_web',{query:request.text,count:5});
  const fetched=await tools.execute('fetch_web',{url:found.results[0].url});
  const page={url:fetched.url,title:fetched.title,text:fetched.content};
  const facts=Object.entries(fields).map(([field,value])=>({field,value,evidence:[{sourceId:'s',quote:page.text.includes(value)?value:page.text.slice(0,8)}]}));
  const body={sources:[{id:'s',url:page.url,title:page.title,identityStatus:'supported',identityQuote:page.text.slice(0,8)}],sourceFacts:facts,skins};
  for(let attempt=0;attempt<5;attempt++) {
    if(attempt) body.verification={facts:facts.map((_,index)=>({index,status:'supported',reason:'transport fixture opinion'})),skins:skins.map((_,index)=>({index,status:'supported',reason:'transport fixture opinion'})),reconciliation:facts.map((_,index)=>({index,disposition:'retained',reason:'transport fixture opinion'}))};
    const response={text:JSON.stringify(body),turnId:'fixture-'+attempt,researchActivity:tools.activity,webEvidence:tools.evidence()};
    if(!await request.inspectWebResult(response,attempt))return response;
  }
  throw Error('native fixture inspection exhausted');
}
module.exports={candidate,researchTools,completeResearch};
