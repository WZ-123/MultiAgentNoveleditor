// Prompt presentation only. Profiles cannot change host permissions or output schemas.
export const ROLEPLAY_PROFILE_VERSION = 1;
export const ROLEPLAY_MODULES = ['persona', 'style', 'examples', 'direction'];
const common = {
  persona: '结合本人可知的身份、关系、经历、欲望与顾虑，保持人物连续性。',
  style: '使用角色自己的口气；对白、动作和情绪具体而简洁，长度服从本轮任务。',
  examples: '示例只演示表达方式，不作为本场发生事实。听到他人的陈述后可以追问或保留疑问；听闻本身不证明陈述属实。',
  direction: '把本轮表演任务与人物知识分开阅读。用可信的动机和行动完成任务，需要新反馈时结束本次响应。',
};
const definitions = [
  ['generic','通用','https://developers.openai.com/api/docs/guides/prompt-engineering',{}],
  ['openai','OpenAI','https://developers.openai.com/api/docs/guides/prompt-engineering',{persona:'按身份、目标、输入、响应示例分层理解本人。人物资料是当前作品依据。'}],
  ['anthropic','Anthropic','https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices',{direction:'依次阅读人物资料、个人见闻和当前任务，各区用途保持独立；按明确目标完成下一步表演。'}],
  ['kimi','Kimi','https://platform.kimi.com/docs/guide/use-partial-mode-feature-of-kimi-api',{persona:'从本人背景、关系、动机和具体处境出发，持续保持人物口气和行为特点。'}],
  ['xai','Grok / xAI','https://docs.x.ai/developers/model-capabilities/audio/speech-to-speech/prompting-guide',{direction:'明确本轮目标、当前交互阶段和停止条件，以角色口吻推进这一阶段。该组织方式借鉴语音指南，不启用语音参数。'}],
  ['deepseek','DeepSeek','https://api-docs.deepseek.com/zh-cn/prompt-library/',{persona:'依据明确的人物背景、态度和语言习惯扮演本人，结合当前情境作出具体回应。'}],
  ['qwen','Qwen / 阿里云','https://help.aliyun.com/zh/model-studio/role-play',{persona:'结合人设、人物关系、经历、关注点和场景要求塑造本人。',style:'保持人物语言风格，以具体动作、表情和对白推进当前交互。'}],
  ['glm','GLM / 智谱','https://github.com/MetaGLM/glm-cookbook/blob/main/basic/character_glm_pysdk.ipynb',{persona:'清楚区分本人设定与对话对象；只使用宿主交付的本人视图和已知关系。'}],
  ['minimax','MiniMax','https://platform.minimax.io/docs/guides/text-chat',{examples:'使用合法的人物示例校准口气和响应方式；示例不是实际历史，也不扩展角色可知范围。'}],
  ['google','Google / Gemini','https://ai.google.dev/gemini-api/docs/live-api/best-practices',{direction:'先明确本人身份，再依当前交互规则与阶段目标完成表演。各身份使用各自指令；不启用 Live API 参数。'}],
];
export const ROLEPLAY_PROFILES = definitions.map(([id,name,source,modules]) => ({id,name,version:ROLEPLAY_PROFILE_VERSION,source,modules:{...common,...modules},scope:'Responses 文本提示词；不启用 Partial、CharacterGLM、M2-her 或 Live 专用字段。'}));
export function normalizeRoleplaySettings(value = {}) {
  const profileId = value.profileId || 'auto';
  if (profileId !== 'auto' && !ROLEPLAY_PROFILES.some(p => p.id === profileId)) throw new Error('未知角色扮演配置');
  const overrides = {};
  for (const [key,text] of Object.entries(value.overrides || {})) {
    if (!ROLEPLAY_MODULES.includes(key) || typeof text !== 'string' || text.length > 16000) throw new Error('角色扮演模块无效或过长');
    overrides[key] = text;
  }
  return {profileId,overrides};
}
const hosts = { 'api.openai.com':'openai','api.anthropic.com':'anthropic','api.kimi.com':'kimi','api.moonshot.cn':'kimi','api.moonshot.ai':'kimi','api.x.ai':'xai','api.deepseek.com':'deepseek','dashscope.aliyuncs.com':'qwen','dashscope-intl.aliyuncs.com':'qwen','open.bigmodel.cn':'glm','api.minimax.io':'minimax','api.minimax.chat':'minimax','generativelanguage.googleapis.com':'google' };
export function resolveRoleplayProfile(connection = {}, model = {}) {
  const inherited=normalizeRoleplaySettings(connection.roleplay), local=normalizeRoleplaySettings(model.roleplay);
  let provider = connection.roleplayProvider || (connection.kind === 'codexSubscription' ? 'openai' : connection.templateId);
  if (['qwen-international','qwen-workspace','qwen-coding','qwen-coding-international','qwen-token'].includes(provider)) provider='qwen';
  if (['glm-coding','glm-international','glm-coding-international'].includes(provider)) provider='glm';
  if (['minimax-cn','minimax-coding','minimax-coding-cn'].includes(provider)) provider='minimax';
  if (['kimi-international','kimi-coding','kimi-coding-international'].includes(provider)) provider='kimi';
  if (!ROLEPLAY_PROFILES.some(p=>p.id===provider && p.id!=='generic')) {
    try { provider=hosts[new URL(connection.baseUrl).hostname] || 'generic'; } catch {provider='generic';}
  }
  const id=local.profileId!=='auto'?local.profileId:inherited.profileId!=='auto'?inherited.profileId:provider;
  const profile=ROLEPLAY_PROFILES.find(p=>p.id===id)||ROLEPLAY_PROFILES[0];
  const modules={...profile.modules,...inherited.overrides,...local.overrides};
  return {...profile,modules,selectionSource:local.profileId!=='auto'?'model':inherited.profileId!=='auto'?'connection':'provider',provider,transport:'responses',specialApiEnabled:false};
}
export function roleplayProfileInstructions(profile) {
  return profile ? '\n\n【表达配置】\n'+ROLEPLAY_MODULES.map(k=>`${k}：${profile.modules[k]}`).join('\n') : '';
}
