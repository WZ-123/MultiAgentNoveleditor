'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const catalog = require('../src/main/modelConfig/providerTemplates');
const config = require('../src/main/modelConfig');
const { ModelSetupService } = require('../src/main/modelConfig/setupService');
const { discoverConnection } = require('../src/main/modelConfig/connectionDiscovery');
const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-provider-presets-'));
  process.env.MANA_USER_DATA_ROOT = root;
  let count = 0;
  const check = (condition, label) => { assert.ok(condition, label); count++; };
  try {
    for (const template of catalog.TEMPLATES.filter(item => item.documentedBases.length)) {
      const baseUrl = template.documentedBases[0].replace('{WorkspaceId}', 'fixture-workspace');
      const preview = catalog.discoveryPreview({ inputUrl: baseUrl, templateId: template.id });
      check(preview.candidates.length === 1 && preview.candidates[0].baseUrl === baseUrl, template.id + ' no fallback to another plan, region or guessed version');
      const suffix = template.protocol === 'responses' ? '/responses' : template.protocol === 'anthropic-messages' ? '/messages' : '/chat/completions';
      check(preview.candidates[0].generationUrl === baseUrl + suffix, template.id + ' protocol endpoint');
      const full = catalog.discoveryPreview({ inputUrl: baseUrl + suffix + '?api-version=fixture', templateId: template.id });
      check(full.candidates[0].baseUrl === baseUrl && full.candidates[0].generationUrl === baseUrl + suffix + '?api-version=fixture', template.id + ' pasted full endpoint and query preserved');
      if (template.protocol === 'responses') {
        const thread = await CodexSessionService.prototype._threadConfig.call({}, { connection: { kind: 'api', templateId: template.id, baseUrl, auth: { mode: 'bearer' } }, model: { id: 'fixture-model', capabilities: {} } }, '', 'provider-test');
        check(thread.model_providers.mana_responses.base_url === baseUrl && thread.model_providers.mana_responses.wire_api === 'responses', template.id + ' runtime uses the same Responses base');
      } else {
        check(!preview.runtimeCompatible, template.id + ' unsupported protocol visible before key transmission');
        await assert.rejects(CodexSessionService.prototype._threadConfig.call({}, { connection: { kind: 'api', templateId: template.id, baseUrl }, model: { id: 'fixture' } }, '', 'unsupported'), { code: 'provider_protocol_unsupported' }); count++;
      }
      const requests = [];
      await assert.rejects(discoverConnection({ inputUrl: baseUrl, templateId: template.id, apiKey: 'fixture', approvedCandidateUrls: [baseUrl + '/models'] }, { fetchImpl: async url => { requests.push(url); return new Response('', { status: 401 }); } }), { code: 'discovery_unauthorized' });
      check(requests.length === template.authCandidates.length && requests.every(url => url === baseUrl + '/models'), template.id + ' unauthorized does not retry another endpoint');
    }
    for (const [url, id] of [
      ['https://ark.cn-beijing.volces.com/api/v3','ark'],
      ['https://ark.cn-beijing.volces.com/api/coding/v3','ark-coding'],
      ['https://coding.dashscope.aliyuncs.com/v1','qwen-coding'],
      ['https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1','qwen-token'],
      ['https://work.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1','qwen-workspace'],
      ['https://api.minimax.cn/v1','minimax-cn'],
    ]) check(catalog.matchTemplate(new URL(url), 'auto').id === id, 'auto match ' + id);
    check(catalog.matchTemplate(new URL('https://api.kimi.com.evil.invalid/coding/v1'), 'auto').id === 'generic', 'similar host is not a provider');
    check(catalog.matchTemplate(new URL('https://proxy.api.moonshot.cn/v1'), 'auto').id === 'generic', 'subdomains are not implicitly trusted');
    for (const [baseUrl,templateId] of [
      ['https://api.moonshot.cn/v1','kimi-coding'],
      ['https://api.kimi.com/coding/v1','kimi'],
      ['https://ark.cn-beijing.volces.com/api/v3','ark-coding'],
      ['https://open.bigmodel.cn/api/paas/v4','glm'],
      ['https://open.bigmodel.cn/api/coding/paas/v4','glm-coding'],
      ['https://api.z.ai/api/anthropic','glm-coding-international'],
      ['https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1','qwen-workspace'],
    ]) check(!catalog.runtimeCompatibility({baseUrl,templateId}).runtimeCompatible, 'wrong plan/path/placeholder must not be sent ' + baseUrl);
    const service = new ModelSetupService({session:()=>{throw Error('must not create runtime');}});
    let state = await config.load();
    await assert.rejects(service.start({id:'unsupported',expectedRevision:state.revision,inputUrl:'https://coding.dashscope.aliyuncs.com/v1',templateId:'qwen-coding',apiKey:'never-store-this',approvedCandidateUrls:['https://coding.dashscope.aliyuncs.com/v1/models']}), {code:'provider_protocol_unsupported'}); count++;
    check((await config.load()).credentials.length === 0, 'unsupported protocol rejected before saving credentials');
    await config.saveCredential({id:'fixture',apiKey:'fixture-key'});
    await config.saveConnection({id:'same-url',credentialId:'fixture',baseUrl:'https://api.minimax.io/v1',templateId:'minimax',discovery:{status:'manual'},models:[{id:'fixture-model'}]});
    let c=(await config.load()).connections[0];
    const secret=await config.credentialSecret('fixture');
    for (const mode of ['responses','tools']) await config.updateModelVerification({connectionId:c.id,modelId:'fixture-model',mode,ok:true,credentialRevision:secret.revision,expectedConnection:c});
    state=await config.load();c=state.connections[0];
    await config.saveConnection({...c,templateId:'minimax-coding'},state.revision);
    c=(await config.load()).connections[0];
    check(c.models[0].verification.responses==='unknown' && c.models[0].verification.tools==='unknown','same URL plan change invalidates both probes');
    check(catalog.discoveryPreview({inputUrl:'https://proxy.invalid/custom/v4',templateId:'glm'}).candidates.length===1,'custom proxy never falls back to official host');
    console.log(`provider-presets: ok (${count} checks; no external requests)`);
  } finally { await fs.rm(root,{recursive:true,force:true}); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
