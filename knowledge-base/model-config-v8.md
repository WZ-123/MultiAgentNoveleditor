# 模型配置与能力验证

来源：[模型配置](../src/main/modelConfig/index.js)、[供应商模板](../src/main/modelConfig/providerTemplates.js)、[模型界面](../src/components/ProviderSettingsPanel.jsx)、[会话服务](../src/main/codex-runtime/codexSessionService.js)。当前持久配置 schema 是 **9**；从8迁移保留原凭据、连接、模型、激活选择及逐档验证记录。

## 配置组成

凭据、连接、模型和激活选择分开管理；连接包含地址、认证方式、查询参数、发现结果和模型能力。支持 API 连接与 Codex 订阅账户路径。迁移逻辑负责旧格式转换，不能把迁移输入视为已验证可用连接。

密钥由宿主 secrets 管理，不写进知识库、渲染日志或报告。连接参数及凭据版本变化后，旧验证结果不能继续证明新配置可用。

凭据轮换以配置文件的提交为生效边界：在现有配置队列内核对版本，先写入独立的新 secretRef，再一次提交该引用与所有复用此凭据的连接模型验证失效。改名保留 Key 和验证；过期表单在写 Key 前拒绝，输入保留。其他配置整份保存也必须核对其读取版本，不能覆盖较新的轮换。secrets 的设置、删除、迁移共用整文件写队列，避免许可等无关凭据的并发写入丢失。

新引用写入失败或配置替换前失败时，旧配置和旧 Key 继续有效。文件替换后仍可能发生同步/读回错误：此时不删除可能已被提交引用的新记录，提示 `credential_save_uncertain`，由刷新读回确认；不能承诺任意 I/O 报错均表示完全未提交。失败或崩溃可能留下未引用记录，本轮未增加自动垃圾回收；它们不参与路由。成功后的旧记录清理失败不反转已提交结果。

验证结果在同一配置队列内检查凭据版本及连接身份后提交；新版本不能继承旧文本或工具证据。激活与运行路由均核对所选思考档位的 `credentialRevision` 与实际 secret 版本；缺少版本的历史证据需要重新验证。探针继续使用未验证的候选路由，正式聊天与默认一次性任务使用受检运行路由。已开始的请求持有旧路由/旧 Key 快照，轮换不等于撤回已发出的请求；下一次取路由须重新验证。设计及本轮实际范围见[凭据轮换记录](../artifacts/chat-chain-audit/report.md#凭据轮换一致性修复2026-10-20)。

新建连接的草稿必须使用已加载的供应商模板；用户在模型页首次快照返回前点击添加时，草稿入口先读回快照，再填入默认地址。加载失败显示错误，不生成空地址伪装成正常预设。已保存连接的编辑与模型选择仍返回同步草稿。

检测、文本验证或工具验证中断后，配置尝试单独保存，供用户继续。设置页显示尝试状态、当前阶段和失败原因，并说明它不影响当前使用的模型。用户可以删除未完成的尝试；删除不会改变已保存连接或当前模型，仅在本次创建的 Key 没有其他连接或尝试引用时清理它。运行中的尝试需先取消，已完成的配置不能按未完成记录删除。 桌面与已认证 LAN 提供同一删除接口；创建和删除均发出配置变更通知以刷新列表。自动清理 Key 时绑定所检查的配置版本，若出现并发修改或新的引用则保留 Key，不覆盖新状态。

## 对话思考档位

对话主模型承担分析、工具调用及结果检查，使用模型实际支持的最高思考档位。新配置默认选择最高已声明档位；已存在的较低档位配置在对话入口升级并核验对应文本/工具能力与凭据版本，失败如实报告，不伪造通过或静默降档。不支持可选推理档位的模型沿其原生默认能力。实际 turn 的 effort、线程目录默认值与界面展示应一致。

## 能力语义

- 模型发现用于获得候选模型，不等于生成请求成功。
- Responses 文本验证必须通过 App Server 的实际请求。
- 工具验证要求看到 `novel_tools.connection_probe` 的成功完成事件。文本提到工具名称不算通过。
- 验证按推理档位记录；UI 展示、验证和激活应使用相同档位。
- 工具探针只证明该次工具链成立，不能替代正式小说 apply_patch、批准与保存验收。
- 工具不可用时文本聊天仍有独立用途；但不能把小说修改请求静默当作可执行任务。

## 供应商兼容

Kimi 接入预设区分开放平台与 Code/Coding 套餐，并分别提供国内、国际地址。国内开放平台是 `https://api.moonshot.cn/v1`，国内 Coding 是 `https://api.kimi.com/coding/v1`；国际对应 `https://api.moonshot.ai/v1` 与 `https://api.kimi.ai/coding/v1`。按 Key 的来源选择预设，不能用开放平台地址验证 Coding Key。依据 [Kimi 官方服务地址](https://www.kimi.com/code/docs/)。旧配置尝试保留原地址，需要点击“修改接入信息”后重新检测；不自动改写或激活已有配置，也不继承旧验证证据。

DeepSeek 与 Kimi 正式线程关闭 code mode，使用原生函数工具和 apply_patch；线程指纹包含对应协议版本，避免复用旧线程中的不兼容 exec 工具历史。Kimi Coding 在 2026-10-23 的实际工具探针曾拒绝 custom exec，修正传输配置后文本和小说工具均通过，详见[本轮记录](../artifacts/chat-chain-audit/report.md#kimi-coding-现有-key-真实连接验证2026-10-23)。`reasoning=none` 还有 [无推理适配器](../src/main/codex-runtime/deepseekNoReasoningBridge.js)。因此“系统完全不存在 Responses 适配层”不是当前事实；该适配器也不构成第二套业务 agent loop。

App Server 可将函数声明放入 `type: namespace` 的 `tools` 中。无推理适配器须保留这类分组，并对声明、历史函数调用和返回调用使用同一命名映射；不能因顶层组数少而把实际工具请求当作纯文本。小说工具和协作工具都需保留各自命名空间，同名函数不得串组。截断集成夹具通过实际 `verifyModel` 文本与 MCP 往返建立凭据版本证据；不得预置成功或补填版本以通过激活。

正式模型运行、文本探针、工具探针和一次性提取任务的工具配置不完全相同。探针超时、失败和取消必须清理监听、定时器及临时线程；不能让验证回合的事件污染聊天窗口。

## 普通 API、套餐与协议预设（2026-10-23）

预设现在分别表达服务商、地区、计费方案和协议，合计25个明确服务预设及1个通用 Responses 入口。没有独立套餐 API 证据的供应商不编造 Coding 地址。官方接入资料只证明地址/协议声明，不代表当前 Key、模型、文本或小说工具已经验证。

| 服务 | 普通 API | 套餐入口 | 官方依据 |
| --- | --- | --- | --- |
| Kimi | 国内 `api.moonshot.cn/v1`、国际 `api.moonshot.ai/v1`，Responses | 国内 `api.kimi.com/coding/v1`、国际 `api.kimi.ai/coding/v1`，Responses | [服务地址](https://www.kimi.com/code/docs/) |
| 智谱国内 | `open.bigmodel.cn/api/v1`，Responses | GLM Coding 也使用 `/api/v1`；不是 Chat Completions 的 `/api/coding/paas/v4` | [Responses](https://docs.bigmodel.cn/cn/guide/develop/responses/introduction)、[套餐工具](https://docs.bigmodel.cn/cn/coding-plan/tool/others) |
| Z.ai 国际 | 官方普通 OpenAI SDK 文档使用 `api.z.ai/api/paas/v4`，Chat Completions | Coding 的 Responses 使用 `api.z.ai/api/v1`；不据 Coding 文档推定普通 Key 已支持该协议 | [普通 SDK](https://docs.z.ai/guides/develop/openai/python)、[Coding Codex](https://docs.z.ai/devpack/tool/codex) |
| 百炼 | 国内 `dashscope.aliyuncs.com/compatible-mode/v1`、国际 `dashscope-intl.aliyuncs.com/compatible-mode/v1`；另提供需填写 WorkspaceId 的工作空间入口，模型必须支持 Responses | 国内 Coding `coding.dashscope.aliyuncs.com/v1`、国际 Coding `coding-intl.dashscope.aliyuncs.com/v1`，仅 Chat Completions；国内 Token Plan `token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` 可选 Responses 模型 | [Responses](https://help.aliyun.com/en/model-studio/compatibility-with-openai-responses-api)、[套餐及协议](https://help.aliyun.com/zh/model-studio/codex)、[国际 Coding](https://www.alibabacloud.com/help/en/model-studio/coding-plan) |
| MiniMax | 国内 `api.minimax.cn/v1`、国际 `api.minimax.io/v1`，Responses | Coding/Token/M Plan 与普通 API 共用相应地区地址，使用专属 Subscription Key，不是通用余额 Key | [国内 Codex](https://platform.minimax.cn/docs/m-plan/codex)、[国际 Codex](https://platform.minimax.io/docs/m-plan/codex)、[套餐 Key](https://platform.minimax.io/docs/m-plan/quickstart) |
| 火山方舟 | `ark.cn-beijing.volces.com/api/v3` | Coding 的 Responses 使用 `/api/coding/v3`；`/api/coding` 是 Anthropic 入口，普通地址不抵扣套餐 | [基础地址](https://docs.volcengine.com/docs/ark/base-url-and-authentication)、[Coding Codex](https://docs.volcengine.com/docs/ark/coding-plan-personal-ai-codex) |

上述地址均为 HTTPS，表内省略协议前缀。Anthropic 原生预设按 Messages 标注，Google OpenAI 兼容预设按 Chat Completions 标注，不再把这些地址声称为 Responses 地址。

**当前传输边界：**本项目原生运行时使用 Responses；本批没有新建通用 Chat Completions 或 Anthropic Messages 转换器。因此百炼 Coding、Z.ai 普通 Chat、Anthropic 原生与 Gemini Chat 预设保留正确地址及官方来源，但明确提示协议未接通，检测按钮不可用；宿主创建/重试、激活、验证及正式运行同样拒绝误发 Responses，不保存新 Key 来伪装配置成功。现有 DeepSeek `none` 专用转换器不被当作其他供应商通用能力。此为尚未完成的接入能力，不是供应商 Key 错误，不能称这些套餐已可用于小说流程。

新建连接只向当前填写并展示的模型列表地址请求，不再自动加入官方备用域名、其他地区/套餐，或猜测追加 `/v1`。完整 `/responses`、`/chat/completions`、`/messages`、`/models` URL 会去掉末端以恢复基址，查询参数保留；模型列表地址和生成验证地址分开展示。官方协议/套餐路径不匹配、未替换 WorkspaceId 会在请求前给出具体提示。列表接口不存在时仍保留手动模型 ID→实际文本→小说工具验证流程，手动 ID 不生成通过证据。

套餐/模板/协议变化参与连接身份，地址相同的 MiniMax 普通→套餐切换也失效旧文本和工具验证。旧连接不会自动改址、换 Key 或激活；公开快照给出协议/地址问题，设置页展示修正提示，旧成功标记不能绕过运行时检查。新的 Qwen、GLM、MiniMax 预设继续继承各自角色表达 profile；火山方舟沿通用 profile，不根据其聚合模型名冒认原厂接口。

本轮模拟检查与界面证据见[供应商预设审计](../artifacts/chat-chain-audit/report.md#供应商普通-api与套餐预设修复2026-10-23)。用户没有其他家 Coding Key，本批未请求这些供应商，不继承前轮 Kimi 真实连接证据作为其他供应商通过结论。

## 验收

配置保存失败、凭据轮换、迟到验证结果、运行中切换模型、未知档位、工具失败但文本可用、订阅登录失效均需验证。主要测试入口在 [开发与发布](development-and-release.md)。本页不声称任何外部供应商、账号或实时服务当前可用。


## HTTP 配置尝试身份（2026-10-19）

LAN HTTP 浏览器没有 randomUUID 时，配置尝试使用 getRandomValues 生成 UUID；无 crypto 的旧环境使用本地计数与随机兼容 ID。这些 ID 仅标识配置尝试，不承担认证、令牌或授权。继续及验证重试保留尝试 ID，修改接入信息生成新 ID并复用已有凭据。未保存的新候选 connectionId 不是已保存连接身份；恢复编辑仅从 originalConnection 还原实际连接 ID，避免再次检测报“原连接已被删除”。

`npm test -- test:model-setup:lan-ui` 使用真实 Chromium 的不安全 HTTP 上下文、生产 LAN 认证/RPC和本地模型列表，覆盖新增、继续、重新编辑与凭据复用；不代表真实局域网设备或外部供应商验收。


## 轮换崩溃与正式小说保存验收（2026-10-20）

本轮在隔离目录对新 secret 写入、配置替换、旧记录清理的替换前后及返回后共 7 个边界发送真实 SIGKILL，由新进程读回：配置提交前仍为旧 Key 与旧证据；提交后为新 Key 与共享模型验证失效。恢复后检查过期验证/表单/配置尝试拒绝，以及显式重新验证、再次轮换。此结论覆盖进程死亡，不覆盖断电和磁盘硬件故障。

桌面与认证 LAN 均已在静音 Electron 中实际执行轮换→原生文本/工具验证→激活→精确修改正式章节→点击原生批准→保存回执→正式读回。批准前正式字节未变化，批准后正文与目标完成状态一致。保存完成后对 Electron 发送 SIGKILL，再由全新 App 读回正文 hash、两次保存记录和凭据版本，无批准/补丁自动重放。供应商与语义结果使用本机确定性夹具；不代表真实模型文学质量或外部供应商验收。命令为 `npm test -- test:credential-rotation:crash` 与 `npm test -- test:credential-rotation:recovery-ui`，实际证据和剩余边界见[补验记录](../artifacts/chat-chain-audit/report.md#凭据轮换崩溃与正式小说保存补验2026-10-20)。

## 角色扮演表达配置（2026-10-21）

内置OpenAI、Anthropic、Kimi、Grok/xAI、DeepSeek、Qwen/阿里云、GLM/智谱、MiniMax、Google/Gemini九家及通用profile。默认值记录官方资料来源和版本，仅影响当前Responses可以表达的人设、风格、示例及本轮指导呈现，不发送Partial、CharacterGLM meta、M2-her专用消息或Live参数。官方预设地址只供接入参考，不能当作Responses文本/工具已验证证据。

连接和模型分别保存roleplay设置。优先级为模型明确选择、连接选择、服务商默认、通用默认；模块覆盖按模型、连接、所选profile逐层继承。自定义地址可手动绑定roleplayProvider，不能据域名或模型名猜测专有接口能力。roleplay设置不改变凭据、验证、思考档位、工具权限或输出schema；模型刷新保留手动覆盖。

设置页可查看来源、编辑四种表达模块、预览生效内容及恢复当前层默认。模型级恢复后继续继承连接设置。保存走现有版本队列与桌面/LAN IPC，过期表单拒绝覆盖。运行开始冻结生效配置及版本；已开始会话继续使用其快照，新演绎使用新配置。切换实际模型或显式应用新profile需重新演绎，不混用旧缓存。

本批实际回归和界面证据见[协议5实施记录](../artifacts/chat-chain-audit/report.md#角色扮演协议5导演引导与九家配置2026-10-21)；没有据提示词存在宣称九家外部接口全部可用或创作质量已提高。

订阅列表保留原生 model/list 的 isDefault 标记。首次选择预选原生默认模型，没有默认标记才用列表首项；刷新保留用户已经启用的选择，不再写死旧模型 ID。账号启动用的内部 bootstrap 路由不是界面推荐模型。

## 本机代理与原生补丁目录（2026-10-24）

DeepSeek正式生成经应用本机HTTP桥接，系统代理可能影响该回环段。原生子进程必须合并大小写NO_PROXY并保留localhost/127.0.0.1/::1绕过项，同时保留原有HTTP_PROXY/HTTPS_PROXY及用户排除项；不关闭整个外网代理。

Kimi Coding国内/国际模板需要显式Codex工具策略（不根据模型名称猜测），才会在实际请求中声明原生apply_patch。MCP连接探针通过不等于补丁可用；本机集成检查同时核对实际请求含apply_patch及批准保存读回。toolOutputTokenBudget=10000是本应用工具上下文策略，独立于模型最大输出字段；上下文容量仍用发现元数据。其他Kimi模型、开放平台及国际端点不继承本批真实验证结论。探针实际调用缺失仍失败，不自动改成通过；后续复测保留失败记录。
