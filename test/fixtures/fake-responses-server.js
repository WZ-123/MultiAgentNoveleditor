'use strict';

const http = require('node:http');
const crypto = require('node:crypto');

function id(prefix) { return `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`; }
// Transport fixture only: semantic task parsing is exercised with live models
// separately. Do not consume the scripted author responses for the scope stage.
function taskIntentFixture(input) {
  const find=value=>{if(typeof value==='string'&&value.startsWith('解析用户本次任务的范围'))return value;if(value&&typeof value==='object')for(const child of Object.values(value)){const result=find(child);if(result)return result;}return null;};
  const prompt=find(input);if(!prompt)return null;
  const context=JSON.parse(prompt.slice(prompt.indexOf('\n')+1));
  return {text:JSON.stringify(require('./semantic-task-fixture').answer(context))};
}
function responseShape(responseId, model, status, output, usage) {
  return {
    id: responseId, object: 'response', created_at: Math.floor(Date.now() / 1000), status,
    error: null, incomplete_details: null, instructions: null, max_output_tokens: null,
    model, output, parallel_tool_calls: true, previous_response_id: null,
    reasoning: { effort: null, summary: null }, store: false, temperature: 1,
    text: { format: { type: 'text' } }, tool_choice: 'auto', tools: [], top_p: 1,
    truncation: 'disabled', usage: usage || null, user: null, metadata: {},
  };
}
function completedEvents({ model, text, reasoningSummary }) {
  const responseId = id('resp');
  const hasReasoning = typeof reasoningSummary === 'string' && reasoningSummary.length > 0;
  const reasoning = hasReasoning
    ? { id: id('rs'), type: 'reasoning', summary: [{ type: 'summary_text', text: reasoningSummary }] }
    : null;
  const message = { id: id('msg'), type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', annotations: [], text }] };
  const messageIndex = reasoning ? 1 : 0;
  const response = responseShape(responseId, model, 'completed', reasoning ? [reasoning, message] : [message], { input_tokens: 12, output_tokens: 5, total_tokens: 17, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } });
  return [
    { type: 'response.created', response: responseShape(responseId, model, 'in_progress', []) },
    ...(reasoning ? [
      { type: 'response.output_item.added', output_index: 0, item: { ...reasoning, summary: [] } },
      { type: 'response.reasoning_summary_part.added', item_id: reasoning.id, output_index: 0, summary_index: 0, part: { type: 'summary_text', text: '' } },
      { type: 'response.reasoning_summary_text.delta', item_id: reasoning.id, output_index: 0, summary_index: 0, delta: reasoningSummary },
      { type: 'response.reasoning_summary_text.done', item_id: reasoning.id, output_index: 0, summary_index: 0, text: reasoningSummary },
      { type: 'response.reasoning_summary_part.done', item_id: reasoning.id, output_index: 0, summary_index: 0, part: reasoning.summary[0] },
      { type: 'response.output_item.done', output_index: 0, item: reasoning },
    ] : []),
    { type: 'response.output_item.added', output_index: messageIndex, item: { ...message, status: 'in_progress', content: [] } },
    { type: 'response.content_part.added', item_id: message.id, output_index: messageIndex, content_index: 0, part: { type: 'output_text', annotations: [], text: '' } },
    { type: 'response.output_text.delta', item_id: message.id, output_index: messageIndex, content_index: 0, delta: text, logprobs: [] },
    { type: 'response.output_text.done', item_id: message.id, output_index: messageIndex, content_index: 0, text, logprobs: [] },
    { type: 'response.content_part.done', item_id: message.id, output_index: messageIndex, content_index: 0, part: message.content[0] },
    { type: 'response.output_item.done', output_index: messageIndex, item: message },
    { type: 'response.completed', response },
  ];
}
function toolEvents({ model, toolName, namespace, arguments: toolArguments = {} }) {
  const responseId = id('resp');
  const encodedArguments = JSON.stringify(toolArguments);
  const call = { id: id('fc'), type: 'function_call', status: 'completed', call_id: id('call'), name: toolName, arguments: encodedArguments };
  if (namespace) call.namespace = namespace;
  const response = responseShape(responseId, model, 'completed', [call], { input_tokens: 10, output_tokens: 4, total_tokens: 14, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } });
  return [
    { type: 'response.created', response: responseShape(responseId, model, 'in_progress', []) },
    { type: 'response.output_item.added', output_index: 0, item: call },
    { type: 'response.function_call_arguments.delta', item_id: call.id, output_index: 0, delta: encodedArguments },
    { type: 'response.function_call_arguments.done', item_id: call.id, output_index: 0, arguments: encodedArguments },
    { type: 'response.output_item.done', output_index: 0, item: call },
    { type: 'response.completed', response },
  ];
}
function customToolEvents({ model, toolName, input }) {
  const responseId = id('resp');
  const call = { id: id('ctc'), type: 'custom_tool_call', status: 'completed', call_id: id('call'), name: toolName, input: String(input || '') };
  const response = responseShape(responseId, model, 'completed', [call], { input_tokens: 10, output_tokens: 4, total_tokens: 14, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } });
  return [
    { type: 'response.created', response: responseShape(responseId, model, 'in_progress', []) },
    { type: 'response.output_item.added', output_index: 0, item: call },
    { type: 'response.custom_tool_call_input.delta', item_id: call.id, output_index: 0, delta: call.input },
    { type: 'response.custom_tool_call_input.done', item_id: call.id, output_index: 0, input: call.input },
    { type: 'response.output_item.done', output_index: 0, item: call },
    { type: 'response.completed', response },
  ];
}
function encodeSse(event) { return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`; }
async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function hasToolOutput(input) {
  const values = Array.isArray(input) ? input : [];
  return values.some((item) => ['function_call_output', 'custom_tool_call_output'].includes(item?.type));
}
function requestInputText(input, maxLength = 200_000) {
  const values = Array.isArray(input) ? input : [];
  const parts = [];
  let length = 0;
  const append = (value) => {
    if (length >= maxLength || value == null) return;
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    const clipped = text.slice(0, maxLength - length);
    parts.push(clipped);
    length += clipped.length;
  };
  const ordered = [
    ...values.filter((item) => ['function_call_output', 'custom_tool_call_output'].includes(item?.type)),
    ...values.filter((item) => !['function_call_output', 'custom_tool_call_output'].includes(item?.type)),
  ];
  for (const item of ordered) {
    if (!item || typeof item !== 'object') continue;
    append(item.type);
    append(item.name);
    append(item.arguments);
    if (['function_call_output', 'custom_tool_call_output'].includes(item.type)) append(item.output);
    if (item.type === 'message') append(item.content);
  }
  return parts.join('\n');
}
// Default structural reviewer for transport tests. This fixture makes no claim
// about semantic quality; delivery tests can supply respondCandidateReview.
function candidateReviewFixture(body) {
  const schema=body.text?.format?.schema;
  const texts=[];const visit=value=>{if(typeof value==='string')texts.push(value);else if(value&&typeof value==='object')Object.values(value).forEach(visit);};visit(body.input);
  const rawInput=texts.join('\n');
  // Full-draft pass in storage/UI tests deliberately retains the candidate.
  // This is a transport fixture, never evidence of a literary improvement.
  if(schema?.properties?.changes){
    for(const text of texts)for(const line of text.split('\n').reverse()){
      try{const payload=JSON.parse(line);if(payload.previousCandidate){const p=payload.previousCandidate;return {text:JSON.stringify({participantCharacterRefs:p.participantCharacterRefs||[],narrativePerspective:p.narrativePerspective||null,changes:p.changes})};}}catch{}
    }
  }
  if(!schema?.properties?.reviews||!schema.properties.issues||!schema.properties.resolutions)return null;
  const refs=schema.properties.reviews.items.properties.resourceRef.enum;
  const citations=schema.properties.issues.items.properties.evidence.items.properties.citationId.enum||[rawInput.match(/"citationId":"(c[0-9]+)"/)?.[1]];
  return {text:JSON.stringify({...require('./draft-comparisons.cjs')({text:rawInput,outputSchema:schema}),...(schema.properties.readingAssessment?{readingAssessment:require('./reading-assessment.cjs')({text:rawInput,outputSchema:schema})}:{}),...(schema.properties.decision?{decision:'ready',summary:'本地结构夹具，仅供原生保存与批准测试。'}:{}),issues:[],resolutions:[],
    ...(schema.properties.revisionRoute?{revisionRoute:{target:'writer',fromRound:0,reason:'结构夹具'}}:{}),
    ...(schema.properties.narrativeAssessment?{narrativeAssessment:{focus:'结构夹具',expanded:[],compressed:[],decision:'ready',rationale:'只验证接口与保存保护，不代表文学验收。',revisionGoal:''}}:{}),
    reviews:refs.map(resourceRef=>({resourceRef,aspects:['timeline','viewpoint','character','world','style','format',...(schema.properties.ending?['ending']:[])],conclusion:'测试夹具意见，不代表内容验收。',limitations:['未调用真实审查模型。']})),
    ...(schema.properties.ending?{ending:{status:'passed',rationale:'结构夹具',evidence:[{citationId:citations[0]}]}}:{})})};
}

async function createFakeResponsesServer(options = {}) {
  const requests = [];
  const modelRequests = [];
  const server = http.createServer(async (request, response) => {
    if (request.method === 'GET' && ['/models', '/v1/models'].includes(request.url)) {
      modelRequests.push({ url: request.url, headers: { authorization: request.headers.authorization || '', xApiKey: request.headers['x-api-key'] || '', apiKey: request.headers['api-key'] || '' } });
      response.writeHead(options.modelsStatus || 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return response.end(JSON.stringify(options.modelsPayload || { data: options.models || [] }));
    }
    if (request.method !== 'POST' || new URL(request.url, 'http://fixture.local').pathname !== '/responses') return response.writeHead(404).end();
    try {
      const rawBody = await readJson(request);
      let contract;const visit=value=>{if(typeof value==='string'){try{visit(JSON.parse(value));}catch{}}else if(value&&typeof value==='object'){if(value.outputContract?.type)contract=value.outputContract;else Object.values(value).forEach(visit);}};visit(rawBody.input);
      // The fixture reads the same prompt contract a real model receives; keep
      // recorded HTTP requests unchanged so transport assertions remain real.
      const body=!rawBody.text?.format?.schema&&contract?{...rawBody,text:{...rawBody.text,format:{type:'json_schema',schema:contract}}}:rawBody;
      requests.push({ body:rawBody, url: request.url, headers: { authorization: request.headers.authorization || '', xApiKey: request.headers['x-api-key'] || '', apiKey: request.headers['api-key'] || '' } });
      const intent=taskIntentFixture(body.input);
      const candidate=candidateReviewFixture(body);
      const selected = candidate ? (body.text?.format?.schema?.properties?.reviews&&typeof options.respondCandidateReview==='function'?await options.respondCandidateReview(body,candidate):candidate) : intent ? (typeof options.respondTaskIntent==='function'?await options.respondTaskIntent(body,intent):intent) : (typeof options.respond === 'function' ? await options.respond(body, requests) : null);
      const events = selected?.customToolName
        ? customToolEvents({ model: body.model, toolName: selected.customToolName, input: selected.input })
        : selected?.toolName
          ? toolEvents({ model: body.model, toolName: selected.toolName, namespace: selected.namespace, arguments: selected.arguments })
        : options.toolName && !hasToolOutput(body.input)
          ? toolEvents({ model: body.model, toolName: options.toolName, namespace: options.namespace })
          : completedEvents({ model: body.model, text: selected?.text || options.text || 'FAKE_RESPONSES_OK', reasoningSummary: selected?.reasoningSummary });
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      for (const event of events) {
        if (response.destroyed) break;
        response.write(encodeSse(event));
        if (event.type === 'response.output_text.delta' && selected?.delayAfterDeltaMs) await new Promise(resolve => setTimeout(resolve, selected.delayAfterDeltaMs));
      }
      response.end('data: [DONE]\n\n');
    } catch (error) {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(options.port) || 0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  return { origin: `http://127.0.0.1:${server.address().port}`, requests, modelRequests, close: () => new Promise((resolve) => server.close(resolve)) };
}

module.exports = { completedEvents, createFakeResponsesServer, customToolEvents, readJson, requestInputText, toolEvents,taskIntentFixture,candidateReviewFixture };
