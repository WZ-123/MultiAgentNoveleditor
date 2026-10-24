'use strict';

// Codex owns the search/read loop. These two read-only tools only transport
// actual queries and pages; they do not select facts, versions or characters.
const crypto = require('node:crypto');
const definitions = [
  {type:'function',name:'search_web',description:'搜索网页，返回候选链接和摘要；用 fetch_web 阅读原文。',inputSchema:{type:'object',properties:{query:{type:'string'},count:{type:'integer',minimum:1,maximum:50}},required:['query'],additionalProperties:false}},
  {type:'function',name:'fetch_web',description:'读取指定网页的完整正文；失败时可选择其他来源。',inputSchema:{type:'object',properties:{url:{type:'string'}},required:['url'],additionalProperties:false}},
];
function createResearchTools(route, routing, abortSignal, onActivity) {
  const controller = new AbortController();
  const signal = abortSignal ? AbortSignal.any([abortSignal,controller.signal]) : controller.signal;
  const officialDeepSeek = route.connection.kind === 'api' && new URL(route.connection.baseUrl).origin === 'https://api.deepseek.com';
  const client = officialDeepSeek
    ? require('./deepseekSearch').createDeepSeekSearchClient({apiKey:route.apiKey})
    : {
      search:async ({query})=>({results:await require('./searchEngine').SOURCES.bing.search(query,routing.searchLanguage,{abortSignal:signal,searchLanguage:routing.searchLanguage,fanworkSphere:routing.sphere})}),
      fetchPage:async url=>{const page=await require('./searchEngine').fetchWebPage(url,{abortSignal:signal,maxChars:Infinity});if(!page.ok)throw new Error(page.error || '网页读取失败');return {url,title:page.title || '',content:page.text};},
    };
  const activity = [], blocks = [];
  return {
    definitions,
    activity,
    evidence:()=>({sourceType:'native-search-tools',blocks:structuredClone(blocks)}),
    close:()=>controller.abort(new DOMException('研究任务已结束','AbortError')),
    async execute(tool,args) {
      signal.throwIfAborted();
      if (!definitions.some(def=>def.name===tool)) throw new Error('未授权的网页工具');
      const entry={type:tool==='search_web'?'webSearch':'pageFetch',tool,arguments:args};
      onActivity?.(entry);
      try {
        const result=tool==='search_web'
          ? await client.search({...args,need_content:false},{abortSignal:signal})
          : await client.fetchPage(args.url,{abortSignal:signal});
        signal.throwIfAborted();
        if(tool==='fetch_web' && result.content) {
          blocks.push({id:`web-${blocks.length}`,url:new URL(args.url).href,text:result.content,sha256:crypto.createHash('sha256').update(result.content).digest('hex')});
        }
        activity.push({...entry,success:true,result});
        return result;
      } catch(error) {
        signal.throwIfAborted();
        activity.push({...entry,success:false,error:{message:error.message,status:error.status,body:error.responseBody}});
        throw error;
      }
    },
  };
}
module.exports={createResearchTools,definitions};
