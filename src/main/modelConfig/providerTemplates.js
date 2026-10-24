'use strict';

const KIMI_CODING_TOOL_POLICY = Object.freeze({ toolOutputTokenBudget: 10000, inputModalities: ['text'] });

const TEMPLATES = Object.freeze([
  { id: 'openai', name: 'OpenAI', hosts: ['api.openai.com'], authCandidates: ['bearer'], documentedBases: ['https://api.openai.com/v1'] },
  { id: 'kimi', name: 'Kimi 开放平台（国内）', hosts: ['api.moonshot.cn'], authCandidates: ['bearer'], documentedBases: ['https://api.moonshot.cn/v1'] },
  { id: 'kimi-international', name: 'Kimi 开放平台（国际）', hosts: ['api.moonshot.ai'], authCandidates: ['bearer'], documentedBases: ['https://api.moonshot.ai/v1'] },
  { id: 'kimi-coding', plan: 'coding', name: 'Kimi Code / Coding 套餐', hosts: ['api.kimi.com'], authCandidates: ['bearer'], documentedBases: ['https://api.kimi.com/coding/v1'],
    // Explicit provider tool contract, independent of discovered model names. The 10k
    // budget limits tool context in Codex; it is not a claimed provider output
    // limit. Context capacity still comes from actual discovery metadata.
    codexToolPolicy: KIMI_CODING_TOOL_POLICY,
  },
  { id: 'kimi-coding-international', plan: 'coding', name: 'Kimi Code / Coding 套餐（国际）', hosts: ['api.kimi.ai'], authCandidates: ['bearer'], documentedBases: ['https://api.kimi.ai/coding/v1'], codexToolPolicy: KIMI_CODING_TOOL_POLICY },
  {
    id: 'deepseek', name: 'DeepSeek', hosts: ['api.deepseek.com'], authCandidates: ['bearer', 'x-api-key'], documentedBases: ['https://api.deepseek.com'], acceptedPaths: ['/', '/v1'], legacyBasePaths: ['/anthropic'], preferredModelHint: 'flash',
    // Official DeepSeek Codex catalog contract. This is transport metadata,
    // not a fallback model list: it is applied only after /models actually
    // returns the matching model id for the documented origin.
    codexModels: {
      // Verified against DeepSeek's official Codex catalog on 2026-09-14.
      'deepseek-flash': { contextWindow: 1048576, truncationLimit: 10000, reasoningEfforts: ['low', 'high', 'max'], inputModalities: ['text', 'image'], defaultVerbosity: 'low', multiAgentVersion: 'v2', supportsImageDetailOriginal: true },
      'deepseek-v4-pro': { contextWindow: 1048576, truncationLimit: 10000, reasoningEfforts: ['low', 'high', 'max'], inputModalities: ['text'], defaultVerbosity: 'low', multiAgentVersion: 'v2' },
      'deepseek-v4-flash': { contextWindow: 1048576, truncationLimit: 10000, reasoningEfforts: ['none', 'low', 'high', 'max'], inputModalities: ['text'], defaultVerbosity: 'low', multiAgentVersion: 'v2' },
    },
  },
  { id: 'anthropic', name: 'Anthropic 普通 API（Messages）', hosts: ['api.anthropic.com'], authCandidates: ['x-api-key'], protocol: 'anthropic-messages', sourceUrl: 'https://docs.anthropic.com/en/api/messages', documentedBases: ['https://api.anthropic.com/v1'] },
  { id: 'xai', name: 'Grok / xAI', hosts: ['api.x.ai'], authCandidates: ['bearer'], documentedBases: ['https://api.x.ai/v1'] },
  { id: 'qwen', name: '百炼普通 API（国内，兼容地址）', profileId: 'qwen', hosts: ['dashscope.aliyuncs.com'], protocol: 'responses', authCandidates: ['bearer'], sourceUrl: 'https://help.aliyun.com/zh/model-studio/codex', documentedBases: ['https://dashscope.aliyuncs.com/compatible-mode/v1'] },
  { id: 'qwen-international', name: '百炼普通 API（国际，兼容地址）', profileId: 'qwen', hosts: ['dashscope-intl.aliyuncs.com'], protocol: 'responses', authCandidates: ['bearer'], sourceUrl: 'https://help.aliyun.com/en/model-studio/compatibility-with-openai-responses-api', documentedBases: ['https://dashscope-intl.aliyuncs.com/compatible-mode/v1'] },
  { id: 'qwen-workspace', name: '百炼普通 API（工作空间，Responses）', profileId: 'qwen', hosts: [], hostSuffixes: ['.cn-beijing.maas.aliyuncs.com', '.ap-southeast-1.maas.aliyuncs.com', '.us-east-1.maas.aliyuncs.com'], authCandidates: ['bearer'], sourceUrl: 'https://help.aliyun.com/zh/model-studio/codex', documentedBases: ['https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'], note: '将 {WorkspaceId} 替换为控制台的工作空间 ID，地域须与 Key 一致；仅选择支持 Responses 的模型。' },
  { id: 'qwen-coding', name: '百炼 Coding Plan（国内，Chat Completions）', profileId: 'qwen', hosts: ['coding.dashscope.aliyuncs.com'], protocol: 'chat-completions', plan: 'coding', authCandidates: ['bearer'], sourceUrl: 'https://help.aliyun.com/zh/model-studio/coding-plan', documentedBases: ['https://coding.dashscope.aliyuncs.com/v1'], note: '使用 Coding Plan 专属 Key（sk-sp-）；该套餐不支持 Responses。' },
  { id: 'qwen-coding-international', name: '百炼 Coding Plan（国际，Chat Completions）', profileId: 'qwen', hosts: ['coding-intl.dashscope.aliyuncs.com'], protocol: 'chat-completions', plan: 'coding', authCandidates: ['bearer'], sourceUrl: 'https://www.alibabacloud.com/help/en/model-studio/coding-plan', documentedBases: ['https://coding-intl.dashscope.aliyuncs.com/v1'] },
  { id: 'qwen-token', name: '百炼 Token Plan（国内，Responses）', profileId: 'qwen', hosts: ['token-plan.cn-beijing.maas.aliyuncs.com'], plan: 'token', authCandidates: ['bearer'], sourceUrl: 'https://help.aliyun.com/zh/model-studio/codex', documentedBases: ['https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'], note: 'Token Plan 与 Coding Plan 的 Key 不互通；仅选择支持 Responses 的模型。' },
  { id: 'glm', name: 'GLM 普通 API（国内，Responses）', profileId: 'glm', hosts: ['open.bigmodel.cn'], authCandidates: ['bearer'], sourceUrl: 'https://docs.bigmodel.cn/cn/guide/develop/responses/introduction', documentedBases: ['https://open.bigmodel.cn/api/v1'] },
  { id: 'glm-coding', name: 'GLM Coding Plan（国内，Responses）', profileId: 'glm', hosts: ['open.bigmodel.cn'], plan: 'coding', authCandidates: ['bearer'], sourceUrl: 'https://docs.bigmodel.cn/cn/coding-plan/tool/others', documentedBases: ['https://open.bigmodel.cn/api/v1'], note: 'Responses 与普通 API 共用此地址，额度由 Key 决定；/api/coding/paas/v4 是 Chat Completions 地址。' },
  { id: 'glm-international', name: 'Z.ai 普通 API（国际，Chat Completions）', profileId: 'glm', hosts: ['api.z.ai'], basePaths: ['/api/paas/v4'], protocol: 'chat-completions', authCandidates: ['bearer'], sourceUrl: 'https://docs.z.ai/guides/develop/openai/python', documentedBases: ['https://api.z.ai/api/paas/v4'], note: '普通 API 按官方 OpenAI SDK 文档配置 Chat Completions；Coding 的 Responses 地址不作为普通 Key 已支持的证据。' },
  { id: 'glm-coding-international', name: 'Z.ai Coding Plan（国际，Responses）', profileId: 'glm', hosts: ['api.z.ai'], basePaths: ['/api/v1'], plan: 'coding', authCandidates: ['bearer'], sourceUrl: 'https://docs.z.ai/devpack/tool/codex', documentedBases: ['https://api.z.ai/api/v1'], note: 'Responses 地址不同于 Chat Completions 的 /api/coding/paas/v4。' },
  { id: 'minimax', name: 'MiniMax 普通 API（国际）', profileId: 'minimax', hosts: ['api.minimax.io'], authCandidates: ['bearer'], sourceUrl: 'https://platform.minimax.io/docs/m-plan/codex', documentedBases: ['https://api.minimax.io/v1'] },
  { id: 'minimax-cn', name: 'MiniMax 普通 API（国内）', profileId: 'minimax', hosts: ['api.minimax.cn', 'api.minimaxi.com', 'api.minimax.chat'], authCandidates: ['bearer'], sourceUrl: 'https://platform.minimax.cn/docs/m-plan/codex', documentedBases: ['https://api.minimax.cn/v1'] },
  { id: 'minimax-coding', name: 'MiniMax Coding / Token / M Plan（国际）', profileId: 'minimax', hosts: ['api.minimax.io'], plan: 'coding', authCandidates: ['bearer'], sourceUrl: 'https://platform.minimax.io/docs/m-plan/codex', documentedBases: ['https://api.minimax.io/v1'], note: '与普通 API 共用地址，使用套餐专属 Subscription Key。' },
  { id: 'minimax-coding-cn', name: 'MiniMax Coding / Token / M Plan（国内）', profileId: 'minimax', hosts: ['api.minimax.cn'], plan: 'coding', authCandidates: ['bearer'], sourceUrl: 'https://platform.minimax.cn/docs/m-plan/codex', documentedBases: ['https://api.minimax.cn/v1'], note: '与普通 API 共用地址，国内和国际 Key 须匹配。' },
  { id: 'ark', name: '火山方舟普通 API', hosts: ['ark.cn-beijing.volces.com'], basePaths: ['/api/v3'], authCandidates: ['bearer'], sourceUrl: 'https://docs.volcengine.com/docs/ark/base-url-and-authentication', documentedBases: ['https://ark.cn-beijing.volces.com/api/v3'] },
  { id: 'ark-coding', name: '火山方舟 Coding Plan', hosts: ['ark.cn-beijing.volces.com'], basePaths: ['/api/coding/v3', '/api/coding'], plan: 'coding', authCandidates: ['bearer'], sourceUrl: 'https://docs.volcengine.com/docs/ark/coding-plan-personal-ai-codex', documentedBases: ['https://ark.cn-beijing.volces.com/api/coding/v3'], note: '套餐专用 /api/coding/v3；普通 /api/v3 不抵扣套餐。' },
  { id: 'google', name: 'Google / Gemini（Chat Completions）', protocol: 'chat-completions', sourceUrl: 'https://ai.google.dev/gemini-api/docs/openai', hosts: ['generativelanguage.googleapis.com'], authCandidates: ['bearer'], documentedBases: ['https://generativelanguage.googleapis.com/v1beta/openai'] },
  { id: 'generic', name: 'OpenAI-compatible', hosts: [], authCandidates: ['bearer', 'x-api-key', 'api-key'], documentedBases: [] },
].map(item => Object.freeze({ protocol: 'responses', plan: 'api', ...item })));

function exactHostMatch(hostname, allowed) {
  const host = String(hostname || '').toLowerCase();
  return allowed.some((item) => host === item);
}
function templateById(id) { return TEMPLATES.find((item) => item.id === id) || TEMPLATES.at(-1); }
function matchTemplate(url, requestedId) {
  if (requestedId && requestedId !== 'auto') return templateById(requestedId);
  const pathname = stripEndpointPath(url.pathname);
  return TEMPLATES.find(item => exactHostMatch(url.hostname, item.hosts) && (!item.basePaths || item.basePaths.includes(pathname)))
    || TEMPLATES.find(item => item.hostSuffixes?.some(suffix => url.hostname.endsWith(suffix)))
    || TEMPLATES.find(item => exactHostMatch(url.hostname, item.hosts)) || templateById('generic');
}
function stripEndpointPath(pathname) {
  const value = String(pathname || '/').replace(/\/+$/u, '') || '/';
  return value.replace(/\/(?:models|responses|messages)$/iu, '').replace(/\/chat\/completions$/iu, '') || '/';
}
function baseCandidate(value) {
  const url = new URL(value);
  url.hash = '';
  url.pathname = stripEndpointPath(url.pathname);
  const queryParams = Object.fromEntries(url.searchParams.entries());
  url.search = '';
  return { baseUrl: url.toString().replace(/\/+$/u, ''), queryParams };
}
function discoveryPreview({ inputUrl, templateId = 'auto', authMode = 'auto', customHeaderName = '' }) {
  const parsed = new URL(String(inputUrl || '').trim());
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('连接地址必须使用 HTTP 或 HTTPS');
  const template = matchTemplate(parsed, templateId);
  const base = baseCandidate(parsed);
  const normalizedBasePath = new URL(base.baseUrl).pathname.replace(/\/+$/u, '') || '/';
  const baseUrl = template.legacyBasePaths?.includes(normalizedBasePath)
    ? new URL(base.baseUrl).origin
    : base.baseUrl;
  // Never try another region, billing plan, or a guessed /v1 path with this Key.
  const bases = [baseUrl];
  const candidates = bases.map((baseUrl) => {
    const models = new URL(`${baseUrl.replace(/\/+$/u, '')}/models`);
    for (const [key, value] of Object.entries(base.queryParams)) models.searchParams.set(key, value);
    const protocol = runtimeCompatibility({ baseUrl, templateId: template.id }).protocol;
    const generation = new URL(`${baseUrl}/${protocol === 'responses' ? 'responses' : protocol === 'anthropic-messages' ? 'messages' : 'chat/completions'}`);
    for (const [key, value] of Object.entries(base.queryParams)) generation.searchParams.set(key, value);
    return { baseUrl, modelsUrl: models.toString(), generationUrl: generation.toString(), origin: new URL(baseUrl).origin };
  });
  const authCandidates = authMode === 'auto' ? template.authCandidates : [authMode];
  return {
    template: { id: template.id, name: template.name, protocol: template.protocol, plan: template.plan, sourceUrl: template.sourceUrl || '', note: template.note || '' },
    ...runtimeCompatibility({ baseUrl, templateId: template.id }),
    candidates,
    authCandidates,
    customHeaderName: authMode === 'custom' ? String(customHeaderName || '').trim() : '',
    queryParams: base.queryParams,
    insecureHttp: parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(parsed.hostname),
  };
}

function runtimeCompatibility(connection) {
  const url = new URL(connection.baseUrl);
  const template = matchTemplate(url, connection.templateId || 'auto');
  const official = matchTemplate(url, 'auto');
  let protocol = official.id === 'generic' ? template.protocol : official.protocol;
  let message = '';
  if (/\{WorkspaceId\}|%7BWorkspaceId%7D/i.test(url.hostname)) message = '请将 {WorkspaceId} 替换为控制台工作空间 ID，并核对地域。';
  if (official.id !== 'generic' && template.id !== 'generic' && official.plan !== template.plan
    && official.documentedBases[0] !== template.documentedBases[0]) message = '地址与所选套餐不匹配，请选择对应的普通 API、Coding Plan 或 Token Plan 预设。';
  if (['open.bigmodel.cn', 'api.z.ai'].includes(url.hostname) && /\/api\/(?:coding\/)?paas\/v4$/u.test(stripEndpointPath(url.pathname))) {
    protocol = 'chat-completions';
    message = `此地址使用 Chat Completions；当前运行时需要 Responses，请改为 ${url.origin}/api/v1。`;
  }
  if (url.hostname === 'ark.cn-beijing.volces.com' && stripEndpointPath(url.pathname) === '/api/coding') {
    protocol = 'anthropic-messages'; message = '此地址使用 Anthropic Messages；Responses 请使用 /api/coding/v3。';
  }
  if (!message && official.id !== 'generic') {
    const expectedPath = new URL(official.documentedBases[0]).pathname;
    if (!(official.acceptedPaths || [expectedPath]).includes(stripEndpointPath(url.pathname))) message = `地址路径与官方预设不一致，请核对 ${url.origin}${expectedPath}，不会自动尝试其他地址。`;
  }
  if (official.id !== 'generic' && /\/anthropic$/u.test(stripEndpointPath(url.pathname))) { protocol = 'anthropic-messages'; message = '此地址使用 Anthropic Messages，不能发送 Responses 请求。请选择对应的 Responses 预设。'; }
  if (['api.kimi.com', 'api.kimi.ai'].includes(url.hostname) && stripEndpointPath(url.pathname) === '/coding') { protocol = 'anthropic-messages'; message = `此地址使用 Anthropic Messages；Responses 请使用 ${url.origin}/coding/v1。`; }
  if (!message && connection.apiProtocol && connection.apiProtocol !== protocol) message = '已保存的协议与当前地址不一致，请修改接入信息并重新验证。';
  if (!message && protocol !== 'responses') message = `该预设使用 ${protocol === 'chat-completions' ? 'Chat Completions' : 'Anthropic Messages'}，当前原生运行时尚未接通此协议，不能使用 Responses 验证。请使用供应商提供的 Responses 接入方案。`;
  return { protocol, runtimeCompatible: !message, compatibilityMessage: message };
}
function assertRuntimeCompatible(connection) {
  const result = runtimeCompatibility(connection);
  if (!result.runtimeCompatible) throw Object.assign(new Error(result.compatibilityMessage), { code: 'provider_protocol_unsupported' });
  return result;
}

module.exports = { runtimeCompatibility, assertRuntimeCompatible, TEMPLATES, baseCandidate, discoveryPreview, exactHostMatch, matchTemplate, templateById };
