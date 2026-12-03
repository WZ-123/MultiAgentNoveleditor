# 开发、验证与发布

开发和验收遵循 [统一工作流](ux-dev-flow.md)。本页只维护命令、验证环境和发布边界，不另行定义一套开发流程。

真实模型测试统一遵循[真实模型验收基准](ux-dev-flow.md#真实模型验收基准2026-10-23用户确认)：以推理与工具执行能力普通的 LLM 验收，禁止使用 Codex 订阅 Terra 及以上模型。下文旧测试条目中的“默认订阅模型”、临时登录副本及指定 GPT 型号不构成调用授权，也不能覆盖该基准；执行前须核对脚本实际连接与型号，未适配的入口不能照旧运行。此说明不代表所有历史脚本已经完成适配。

命令依据：[package.json](../package.json)、[test-scripts.json](../test-scripts.json)、[maintenance-scripts.json](../maintenance-scripts.json)。配置声明 Node 24.19.0；运行前核实本机版本，不把其他版本上的结果当作发布环境证明。

## 开发命令

| 目的 | 命令 |
| --- | --- |
| 开发启动 | `npm run dev`（转到 dev-start） |
| 开发认证 | `npm run dev:auth` |
| 前端构建 | `npx vite build` |
| 主测试集合 | `npm test -- test:unit` |
| 真实 Redis Relay 状态契约（需 `redis-server`，仅使用临时 Unix socket） | `npm test -- test:relay:redis-contract` |
| 源码质量审计 | `node test/code-quality-audit.js` |
| 反馈构造、存储安全与同步 | `npm test -- test:feedback` |
| 反馈表单与同步状态 UI | `npm test -- test:feedback:ui` |
| 删除恢复与搜索导航反例及关联函数检查 | `npm test -- test:structure-search` |
| 创建中刷新、同名重建、返回恢复与搜索乱序 UI | `npm test -- test:structure-search:interleavings-ui` |
| 编辑保存、切项目、卷节恢复 UI | `npm test -- test:editor-workflow:ui` |
| 任务完成状态与容差 | `npm test -- test:task-completion` |
| 写作资料、阶段取消、审校证据与模型截断 | `npm test -- test:writing-workflow` |
| 写作完整用户流程与错误恢复 | `npm test -- test:writing-workflow:ui` |
| 原生模型链测试 | `npm test -- test:codex-native` |
| 资源事务测试 | `npm test -- test:mcp-mutations` |
| 原生 UI 流程 | `npm test -- test:ui-e2e` |
| 供应商预设、协议和套餐隔离 | `npm test -- test:provider-presets` |
| 本机HTTP代理与实际供应商探针 | `npm test -- test:http-provider:diagnostic -- deepseek`（或`kimi`，须明确授权） |
| 真实DeepSeek/Kimi原生工具与双宿主恢复 | `npm test -- test:tool-calls:providers:live-ui -- deepseek`（或`kimi`，须明确授权） |
| 聊天模式边界、旧任务事件与恢复回归 | `npm test -- test:tool-calls:scope` |
| 明确授权的真实Luna跨项目、停止和重启流程 | `npm test -- test:tool-calls:projects:luna-live` |
| 明确授权的真实6 Luna创作执行原则验证 | `npm test -- test:execution-principles:luna-live` |
| 模型配置 UI | `npm test -- test:responses-config:ui` |
| 导入 UI | `npm test -- test:import-saga:ui` |
| 安全扫描 | `node scripts/run-maintenance-script.js security:scan:current` |
| 构建发布包 | `npm run build` 或平台 build 脚本 |

2026-10-19写作主干集成复核：主集合新增`writing-lifecycle-boundaries.test.js`，覆盖候选检查点失败、交付/交接中停止、目录加载中停止、预先取消审查、迟到成功/失败及评估后资料版本变化。写作UI新增独立审查停止后的终态及正式正文不变检查；可设置`MANA_WRITING_UI_EVIDENCE_DIR`将本轮截图单独存档。当前结果为50文件单元、21组写作UI及原生聊天两阶段通过，实际范围和限制见[集成审计](../artifacts/chat-chain-audit/report.md#写作重构主干集成复核2026-10-19)。

2026-11-28 源码质量审计改用 ESLint 的语法与作用域信息查找未使用的导入、识别 JSX 组件，以及检查 React Hook 初始化时可直接确定的提前读取。模块循环沿用架构依赖图。把实际编辑器的 `dataTabLabel` 移到 `editorTabs` 后，旧版报告 Hook 所在行，新版定位读取标识符所在行。新增 3 个主集合回归，覆盖原故障、作用域与延迟回调、JSX 自动运行时。Node 24.19.0 下新增回归、架构检查、资料写入 5 项、编辑保存时序 21 项及 Vite 构建通过。生产源码扫描报告 0 条，清理了 26 个未使用的 React 默认导入和 1 个未使用图标导入。任意动态调用的运行时顺序不在静态审计范围内。

`npm test` 需要测试名称。`npm run build` 是发布构建，不是单纯 Vite 编译。真实供应商测试可能使用账号和费用，不能与本机 Fake Provider 测试混为一谈。实际服务端口取脚本输出；测试启动客户端前关闭音频。

`test:execution-principles:luna-live` 仅在用户当次明确授权 `gpt-6-luna` 时运行，不属于默认单元集合。须先构建前端，并通过 `MANA_LUNA_CODEX_BINARY`、`MANA_LUNA_CODE_MODE_HOST` 指定同版本已安装运行时，可用 `MANA_LUNA_RUNTIME_VERSION` 记录版本。脚本不下载或替换产品运行时；实际模型列表必须有精确的 `gpt-6-luna`，全部生成请求固定该模型及max，不回退。使用已有登录的访问令牌进行临时外部令牌认证，不复制刷新令牌；测试小说、配置和运行时链接放临时目录，结束清理。窗口全程静音隐藏、不激活或抢焦点。普通写作和角色演绎通过实际UI批准，独立审查保持只读；模型语义与截图仍需人工复核，退出0不等于任意题材通过。不同运行时的证据单独记录，不据测试覆盖声明捆绑安装包通过。

文风详略专项可用`MANA_LUNA_CASES=writer-style,writer-style-dense`：沿正式提取与来源核对生成文风，经正式`buildWritingContext`读取隔离项目的`style:memory`，调用正式独立作者提示和schema。12条与19条合成记录用于观察详略是否随记录粒度机械增长；这是作者组件测试，不替代角色整链及批准保存验收。`MANA_LUNA_STYLE_ANALYSIS_DIR`可显式复用同来源hash的已有实测提取结果，回执记录复用来源，不计作重新采集；`MANA_LUNA_EVIDENCE_DIR`隔离各轮证据。`passed`仅代表调用与结构成功，人工文学判断单独记录，不把字数或退出码当作详略合格。

`MANA_LUNA_CASES=writer-chain,writer-chain-dense`进一步通过正式作者执行、prepare_novel_patch、独立候选审查及revise_roleplay交接测试同两种记录粒度，最多两次表达返修。输入使用真实样本文风，事件为合成账本；建场/角色及记忆生成明确使用夹具，不将此项报告为真实演绎整链。每个正文版本、实际作者输入、审查报告与是否释放补丁分别落证据；正式小说须保持不变，批准/保存另跑现有UI回归。角色回归已加入`roleplay-author-chain.test.js`，覆盖输入保真、返修旧稿、审查分项、版本和来源保护。

`writer-chain-revision-control`为受控反例：初稿是19条事件的直接拼接夹具，明确不算模型生成；真实模型负责审查、返修和再审，用于验证缺陷能否回到原writer，不与正常初稿质量混算。

## 验证层次

1. 纯函数/存储：资源映射、hash、锁、事务、授权、配置迁移。
2. 原生集成：本机 Fake Responses 服务 + 实际 App Server + MCP/补丁/批准/提交。
3. UI：从真实界面产生参数，覆盖切换、失败、恢复和保存读回。
4. 真实供应商：验证请求兼容与实际模型行为，记录供应商、模型、档位和时间。
5. 安装包：检查目标平台包内运行时、资源和启动流程。

不得用第二层手工补齐 Skill/resourceRef 的输入证明第三层自然语言聊天可用。`run-unit-tests.js` 的集合包含原生集成测试，可能需要本机监听；不是所有列入集合的测试都完全离线。仓库其他历史测试不一定仍对应现有 API。

## 发布边界

发布回执的 `reasoningRedacted` 覆盖用户界面（含桌面和配对客户端）、提交的反馈和可分享的诊断。每一项都需要独立的包内证据。测试须在同一原生回合实际收到合成的私有推理标记和公开回复，再从对外入口读回数据，验证私有内容已去除、公开内容仍可用。读旧运行或重试已持久化的反馈也适用此规则。本机私有原生会话历史可为恢复保留原始内容。此范围由产品负责人于 2026-11-30 确认。

[build-release](../scripts/build-release.js)、[verify-release-package](../scripts/verify-release-package.js)、[聚合器](../scripts/aggregate-release-receipts.js) 和 [release workflow](../.github/workflows/release.yml) 是当前执行入口。

受保护的 `live-provider-smoke` 作业使用 `MANA_DEEPSEEK_LIVE_KEY` 运行 `npm test -- test:deepseek:release`。同一 `deepseek-v4-flash` 在 max 与关闭思考两档均须通过文本与工具验证。输出四项成功后作业通过。

五平台界面作业执行 `npm test -- test:ui-e2e -- --release`。它使用本机合成供应商、真实原生运行时和两个独立的隐藏 Electron 进程。各平台上传批准、拒绝、部分保存、手动继续、重启后恢复同一线程的截图和两份进程回执。可用 `MANA_NATIVE_UI_EVIDENCE_DIR` 指定证据目录。

聚合器要求 darwin-arm64、win32-x64、win32-arm64、linux-x64、linux-arm64 五个目标的有效 receipt。包内 Skill 校验当前要求七个，名单见运行契约。安装包架构、sidecar、hash、资源、签名和对应检查结果必须与 receipt 一致；unsigned 本地验证不能代替正式签名发布。

本页不给出“已可发布”结论。旧平台验收日期、历史产物和预留的维护命令不能证明当前门禁通过。

## 知识库自身检查

更新后检查所有文档相对链接、代码路径、命令注册及脚本文件是否存在。若注册命令引用缺失脚本，标为不可用，不能继续作为必须运行的有效门禁。本次重建仅验证文档结构与引用，不重复运行产品测试或继承旧验收通过状态。


本次核对结果：`test-scripts.json` 注册的 Node 脚本均存在。`maintenance-scripts.json` 中以下两项引用缺失脚本，当前不可用，且本次未修改注册表：

| 注册名 | 缺失文件 |
| --- | --- |
| `verify:knowledge:codex-harness` | `scripts/verify-codex-harness-knowledge.js` |
| `verify:test:full-product-headless` | `scripts/verify-full-product-headless-test-contract.js` |

不能用这些命令的注册记录证明存在有效知识库门禁或全产品无头测试。


## 聊天链回归入口（2026-09-22）

- `npm test -- test:unit`：主测试含聊天身份/启动/恢复/范围及 LAN 并发回归。
- `npm test -- test:ui-e2e`：前端构建 + 静音 Electron，隔离小说与模拟 Responses。覆盖资料页普通发送、人物卡/世界观刷新、草稿冲突、跨项目确认恢复、停止与部分保存、编辑器选区/插入/旧版本拒绝、重启。

- `npm test -- test:chat-chain`：仅聊天契约及 LAN HTTP 测试，仍需要本机监听端口权限。
- `npm test -- test:chat-tree`：隔离存储与原生运行替身，验证版本、删除/撤销、过期操作、生成准备恢复和历史上下文；已加入主单元入口；另含8组复审反例（终点、恢复选择、旧回退、上下文、重试、写入故障及收尾锁）。
- `npm test -- test:chat-tree:ui`：构建后运行隐藏静音 Electron，生产 renderer/preload/IPC/store，原生传输为替身；含双保存、历史生成、两种删除、重载撤销、失败重试与窄屏编辑。runner 核对末尾回执和源码前后哈希。
- `npm test -- test:chat-tree:restart-ui`：两个独立隐藏静音 Electron 进程，共享临时宿主数据；保存双删除与运行中部分文本，直接退出后恢复，清空 sessionStorage，验证持久重试、撤销和后续导入上下文。原生传输为替身，结束清理。
- `npm test -- test:chat-tree:live-ui`：真实 DeepSeek 与原生运行时的合成编号对话，核对早期生成排除后续、编辑回复改变模型上下文、用户新分支及切树后的普通发送。复用本机已有 DeepSeek 凭据到临时配置，支持以 `MANA_DEEPSEEK_KEY_SOURCE_ROOT` 指定来源；不输出密钥、不改原配置，结束清理。另验证真实模型在两种删除及撤销后的上下文。该入口不验证小说文学质量或真实写入。专项 UI/live/restart runner 可用 `MANA_CHAT_TREE_EVIDENCE_ROOT` 指定独立证据目录。
- `npm test -- test:chat-chain:live`：小规模真实模型读取、确认保存、拒绝。默认复用已有 live acceptance 配置；可用 `MANA_LIVE_CONFIG_ROOT` 指向已有配置目录。只复制配置到临时隔离目录，结束清理，不修改原配置或真实小说。缺少配置时失败，不用模拟服务冒充。

原生聊天UI每阶段必须由末尾断言写出完成回执，runner同时核对阶段与passed；仅进程退出0不能计通过。测试默认后台隐藏且静音，不调用 show/focus/activate。截图使用 stayHidden 捕获并有界等待绘制，实际打开复核；不为截图抢占用户焦点。模型夹具初始化应走生产文本验证和MCP探针，不以直接写verification成功记录代替这条链。2026-10-20恢复后，最终严格夹具、单次73文件主集合及完整两阶段UI通过；完成回执还核对宿主原生线程身份跨重启一致，范围与限制见[收尾复验](../artifacts/chat-chain-audit/report.md#完整主集合与聊天ui收尾复验2026-10-20)。

实际本轮证据及限制见 [聊天链审计报告](../artifacts/chat-chain-audit/report.md#实施记录2026-09-22)。


## 当前写作职责修复的验证入口（2026-10-19）

主集合新增writing-intent-context.test.js（包含R2正反例、真实隔离资料、问题状态队列与ID分配），narrative-audit.test.js改测来源/接口边界，不再把预制语义图当正确性证明。可单独运行 `node test/writing-intent-context.test.js`、`node test/narrative-audit.test.js`，完整集合仍为 `npm test -- test:unit`。

普通聊天当前采用主模型直接执行；不得让测试夹具偷偷补前置解析结果。`test:reference-error:live-ui` 使用真实 DeepSeek、隔离合成小说、生产渲染器/IPC和原生批准，断言原句零前置解析、最高档位、实际读取、批准前不写、保存/编辑器读回、拒绝确定收尾、修改意见后修订重提与再次批准及重载，并核对末尾完成回执。候选审查含真实独立意见、具体引文和新版本再审，不用结构夹具代替内容验收。旧写作多阶段UI属于历史入口，迁移结果单独记录。测试客户端始终静音并后台隐藏。

当前轮次、冻结源码、结果与未通过内容见[修复记录](../artifacts/chat-chain-audit/report.md#按r2审计实施职责修复2026-10-19)。自动回归通过不覆盖模型漏报、实际正文质量或打包运行时；不得凭报告格式齐全宣称已发布或已完整修复。

## 导入安全回归（2026-10-19，独立树）

- `npm test -- test:data-import-safety`：生产存储/IPC + 模拟模型/网页，覆盖身份、离线、角色重建、世界观保真、分析失败、合并版本/重启/部分写入、补全并发编辑和取消；包含六个设计反例的正向断言、进程退出恢复、跨进程并发和二进制恢复。
- `npm test -- test:import-saga:ui`：静音隔离 Electron，覆盖导入到正式读回、离线确认、部分结果审阅、合并冲突与角色重建的拒绝/确认。早期场景替换分析生产者；新增事实流程运行真实分析器，仅替换原生模型运输。网页审阅 UI 替换网页候选生产者，补全服务另有运输替身的关联测试。不能当作真实模型/网页验收。
- 主 `test:unit` 已纳入导入安全及相关回归；UI 测试分发已在 main.js 接通。证据放于 `artifacts/data-import-safety-audit/`，不复用聊天链测试数据。

三个 P1 的严格正向回归为 [import-transaction-p1.test.js](../test/import-transaction-p1.test.js)，已加入上述两个后端入口。检查已有值拒绝、稳定身份与原始 Markdown、各持久化分界的退出/恢复、目标持久保留、登记归属、跨进程取消、终态/回执一致、过期租约及 SIGKILL。子进程故障注入器只接收测试临时根中的运行记录；测试成功必须满足保存不变量，不能把复现错误的脚本退出 0 算作通过。UI 另从实际入口验证拒绝后的正式世界观/时间线可见、重载后的提升恢复、提交决定前后取消和初次自动提升取消。具体执行证据与边界以审计报告的最新记录为准。

本次没有发布、推送或主线集成；实际结果见 [审计报告](../artifacts/data-import-safety-audit/report.md)。

唯一状态权威回归为 [import-authority-regression.test.js](../test/import-authority-regression.test.js)，已加入 test:unit 和 test:data-import-safety；先保留四个反例的正确性断言，再检查所有入口、材料/运行写入分界、真实进程死亡、旧提升/合并接管及来源失败恢复。`npm test -- test:import-authority-audit` 另运行跨入口反例复核、取舍重置与 501 项完整集合检查。公共合并/审阅/分析 API 现在通过命令确认，宿主调用方须 await；不存在未确认即默认生效的同步取舍。旧“新服务读取必定中断分析”断言被纠正，实际进程死亡后的恢复由 SIGKILL 回归覆盖。

导入 UI 新增另一名称选择、失败取消、已有项目合并决定前后取消，以及尚无暂存 ID 的来源恢复；UI 测试使用确定性分析输入，主进程与正式存储真实执行。入口、状态、正式读回与回执是完成依据，不以测试条数代替验收。实际本轮结果见审计报告最新阶段。

2026-10-19 本独立树的唯一状态权威重做已完成冻结后验证；验收应使用审计报告最新一节的 `authority-*-release.log`、诊断回执和源码冻结清单，不能沿用同目录旧阶段的通过结果。界面验证包括原数据拒绝、合法改名、暂存前恢复、失败取消、已有项目提交决定前后竞争及正式读回；实际 SIGKILL 由隔离后端进程覆盖。完整记录见 [当前交付前审计](../artifacts/data-import-safety-audit/report.md#唯一状态权威重做与交付前反例审计2026-10-19)。

## 请求语义协议v3回归（2026-10-20）

- `npm test -- test:semantic-intent`：生产请求绑定、结构/归属校验、宿主记录实际原请求、无正则预判、只读阻写、逐资源删除、冻结范围、来源选择、问答或启动失败后继续、旧任务新章身份、缺失记忆快照和启动中取消。已纳入主集合及写作关联入口。
- `npm test -- test:task-completion`含10组最新来源权威反例、完成状态、授权和资源契约。旧显式ID也必须通过当前分支最新有效尝试判断，不能先过滤掉后续完成或活动尝试。原生UI同时检验真实Continue草稿的活动/完成时恢复、零额外模型调用及同一原生threadId冷启动。
- `npm test -- test:semantic-intent:live`：使用临时登录副本及隔离资源，测试真实模型的语义解释；不生成或保存真实用户正文。可用 `MANA_STUDY_CODEX_BINARY` 明确指定完整配套运行时，`MANA_SEMANTIC_CASES` 选择定向场景；结果名可由 `MANA_SEMANTIC_RESULT_NAME` 指定。不要把模拟语义运输替身当真实理解验证。
- 写作UI与原生聊天UI保持静音，新增功能问答、只读阻写、删除拒绝/批准/正式读回及插入问答后的继续任务。原生UI每轮使用独立临时目录，截图可通过 `MANA_NATIVE_UI_EVIDENCE_DIR` 放入本轮证据目录。

本轮设计、失败材料、实际通过范围与完整主集合边界见[请求语义复审](../artifacts/chat-chain-audit/report.md#请求语义统一改造复审2026-10-20)。写作UI每步45秒检查不变；完整多场景运行可用MANA_WRITING_UI_TIMEOUT_MS提高测试总时限，不改变产品推理时限。

## 导入剩余闭环回归（2026-10-20）

- `npm test -- test:import-closure`：原100ms分析期限、新增结果收集/持久确认延迟反例、真实超时/迟到/取消与搜索链接结构回归；不放宽产品期限。
- `npm test -- test:import-enrichment:live-ui`：静音隔离Electron，从实际角色卡按钮使用真实网络和真实订阅模型，逐字段审阅后核对正式资源及回执哈希。临时登录副本仅在隔离用户目录内使用；测试通过实际模型发现与激活API配置模型，不注入搜索/模型结果。可用 `MANA_STUDY_CODEX_BINARY` 指定配套运行时，`MANA_IMPORT_LIVE_UI_OUT` 指定本轮证据目录，`MANA_TEST_RENDERER_ROOT` 指定预先构建的独立测试渲染目录，避免共享dist变化。
- 真实UI在 `review-pending.json/png` 生成后等待代理查看来源及画面；须按当轮review.id写入 `review-decisions-<review.id>.json`，每个字段明确为候选序号或reject。不得复用旧review取舍或自动确认所有模型候选。720秒是包含人工审阅的测试外壳上限，语义请求仍为原45秒。

具体通过样例、失败历史和未验证范围见[剩余三项闭环报告](../artifacts/data-import-safety-audit/report.md#剩余三项闭环2026-10-20)。

卷节删除与本地搜索的针对入口：`npm test -- test:structure-search`；静音隔离 Electron：`npm test -- test:structure-search:ui`。后者使用专用构建目录和隔离用户数据，证据写入 `artifacts/data-import-safety-audit/structure-search-2026-10-20/`，不修改真实作品。构建、函数回归与 UI 证据分别解释，不能由这些入口推出模型、网络、跨平台或安装包验收通过。
新增反例函数检查已纳入上述 `test:structure-search` 及单元集合；`npm test -- test:structure-search:closure-ui` 单独构建并运行静音隔离 Electron，覆盖恢复结构删除、角色草稿导航、迟到快照、删除空章停止自动保存、恢复竞争、跨章节通知及坏行搜索。证据写入同目录 `closure-fix/`，事务提交前后进程中断脚本为该目录 `recovery-probes.cjs`。

严格复核入口补充：`test:unit` 和 `test:import-closure` 纳入 `import-provider-isolation.test.js`；期限测试增加同步阻塞，链接测试增加跨作品同名缓存证据隔离。真实补全UI默认使用项目自带运行时、默认搜索，实际打开模型设置并选择列表中的产品默认模型；`MANA_IMPORT_LIVE_WITH_ANALYSIS=1` 在真实补全保存后追加从文件选择入口开始的真实分析、逐项审阅、提升与正式读回（不替换分析器或模型运输）。两类审阅决定均绑定当轮review.id；文件选择对话框仅指向隔离材料，其他生产链路不替换。完整UI需同时核查保存与打开之间的可见状态，不能用延时后才点击的数据页证明快速操作可用。


手工草稿/无损保存针对入口：`npm test -- test:manual-drafts`；静音隔离界面与localhost LAN：`npm test -- test:manual-drafts:ui`。后者先构建到独立`.cache/manual-drafts-ui-dist`，证据位于`artifacts/data-import-safety-audit/manual-drafts-2026-10-20/`。完整单元入口失败及已有卷节UI失败必须按实际记录保留，不能由该针对入口推断全树或安装包通过。

## 来源权威与结局真实模型补验（2026-10-20）

- `npm test -- test:source-authority:live --authorized-temporary-auth`：两个只读结局样本，走实际模型 schema、引用解析及正式版本验收。
- `npm test -- test:source-authority:live-ui --authorized-temporary-auth`：构建独立渲染目录后启动静音隔离客户端，从原始聊天请求验证原生批准/拒绝、评阅、版本冲突和继续；从文件入口导入超过四万字的 Chatbox 来源，经真实分析、逐字段事实审阅和正式项目读回。长来源等待代理检查实际候选并写入该轮 decisions 文件，不自动全选模型意见。
- 这两个命令必须有用户明确授权临时认证副本及真实模型调用；标志本身不构成授权。只复制认证到临时隔离目录，结束清理。`MANA_SOURCE_LIVE_OUT` 选择独立证据目录，UI 可用 `MANA_SOURCE_LIVE_MODEL` 从实际发现列表选择模型，`MANA_SOURCE_LIVE_CASES` 指定场景；它们不改变模型输出或业务状态。

实际执行、失败轮次、模型及验收边界见[补验记录](../artifacts/data-import-safety-audit/report.md#结局评阅与长对话最终决定真实模型补验2026-10-20)。命令注册不代表当前全产品通过，也不替代安装包与跨平台验证。

## 自定义 Skill 回归（2026-10-20）

- `npm test -- test:custom-skills`：隔离生产存储、冲突与迁移、YAML正文保真及真实App Server发现/同步/重启/错误重试；已加入现有主集合。
- `npm test -- test:custom-skills:ui`：独立渲染目录、静音隔离Electron、生产IPC与真实原生运行时、确定性Responses、LAN回环HTTP；测试保存需读回正式索引，截图须人工打开复核。
- `npm test -- test:custom-skills:live`：临时复制现有登录，仅在实际发现`gpt-6.1-sol`时运行两轮Skill探针，不换模型。可用`MANA_STUDY_CODEX_BINARY`指定已有完整配套运行时；不修改项目打包运行时。结束删除登录副本和隔离数据。

本轮结果、失败历史、Node与打包边界见[Skill审计](../artifacts/chat-chain-audit/report.md#自定义-skill-身份原生同步与-yaml-修复2026-10-20)。

六类复审新增 source-authority-reaudit.test.js，已接入既有 test:source-authority 与主集合；覆盖正文空行/标题清空、特殊扩展键、错角色记忆、意见源读取失败、提示变更缓存失效、空角色目录 schema 及持久结局刷新/继续与独立维度。MANA_SOURCE_UI_OUT 可将既有来源 UI 回归输出到独立本轮目录。新增真实 UI 场景 ending-stale-continue-current-version 需与批准、版本冲突前置一起选择，不把只跑后置场景的失败写成通过。实际范围见[六类复审记录](../artifacts/data-import-safety-audit/report.md#六类来源权威复审与必要补修2026-10-20)，不沿用旧56文件或他线全集成功。

第二轮删除/恢复与搜索/导航反例入口：`npm test -- test:structure-search:second-closure-ui`，构建目录 `.cache/structure-search-second-closure-dist`，证据位于 `artifacts/data-import-safety-audit/structure-search-2026-10-20/second-closure-fix/`。`test:structure-search` 与单元集合纳入懒加载并发检查，结构/搜索集合新增合法JSON异常记录、物理行隔离和兼容输入。该入口验证命名反例、恢复重试及正式读回，不代表退出后的未保存草稿恢复、独立LAN或跨平台安装包已验收。


## 角色资料质量回归（2026-10-21）

- `npm test -- test:character-facts`：中文全/半角字段解析、简介/战斗数据与性格/台词分离、场景不冒充台词、时装来源版本独立、实际生产请求携带共同规则、原文保留及候选审阅/正式读回。运输替身仅证明接线和数据规则。
- `npm test -- test:character-facts:live`：产品默认订阅模型、生产提取/重建/合并提示、合成反例材料；临时认证副本仅存于隔离目录，结束清理。输出保存在 `artifacts/data-import-safety-audit/character-facts-2026-10-21/live-results.json`，必须逐项人工比对来源，进程退出0不代表内容验收。
- 关联 UI 复用 `test:import-saga:ui`，支持 `MANA_TEST_RENDERER_ROOT`、`MANA_IMPORT_UI_LOG_DIR` 和 `MANA_IMPORT_UI_ARTIFACT_DIR` 隔离输出。窗口保持隐藏、静音，截图使用 stayHidden。

本轮实际结果及限制见[角色资料审计](../artifacts/data-import-safety-audit/report.md#角色资料简洁性与事实边界统一筛查2026-10-21)。

## 角色扮演验证入口（2026-10-21）

- `npm test -- test:roleplay`：宿主隔离、轮次、来源、停止、预算及 64 项资源边界，加固定 App Server 的零工具请求验证。
- `npm test -- test:roleplay:ui`：前端构建、真实入口批准/拒绝/返修/停止继续，以及两个独立 Electron 进程的退出恢复和项目切换。
- `node scripts/run-roleplay-ui.js --live --maintenance-only`：先构建 `.cache/roleplay-dist`，使用原生 DeepSeek 在隔离小说的角色模式中验证人设编辑、拒绝、重新提交、批准、正式读回与重载；静音隐藏窗口。
- `npm test -- test:roleplay:live-ui`：当前配置真实模型在隔离小说上的完整生成、审查及批准保存，不替代全部语义场景验证。
- `npm test -- test:roleplay:restart-ui`：单独重跑宿主进程重启验收。

当前证据与失败以聊天链审计的角色扮演节为准；新测试会静音并使用隐藏窗口，不修改用户正式小说。

## 文风专项（2026-10-23）

- `npm test -- test:style`：自动/手动50000码点采样、Unicode/来源映射、并行观察与独立核对、失败中止、真实工具进度运输、候选/原字节保留、同项目去重、原文风与来源版本冲突、写作上下文包含文风及默认资料。
- `npm test -- test:style:ui`：构建与隐藏静音文风页流程；提取为确定性夹具，覆盖切项目、待审恢复、拒绝、批准保存读回、来源冲突与窄窗口。
- `npm test -- test:style:sampling-live-ui`：隐藏静音、隔离数据、指定原生DeepSeek/max；测试脚本现场生成9章无个人信息的虚构文本，自动采集50000码点并行观察、独立核对、界面批准、正式读回及重载。不会读取用户真实小说或旧作品语料；凭据仅在临时隔离目录使用并清理，证据写入`artifacts/style-imitation-audit/sampling-2026-10-23/live/`。这是流程与接线实测，不是原作品文学质量或同材料速度A/B。
- `scripts/check-style-imitation-live.js`：需显式 `MANA_STYLE_MODEL=k3|deepseek-flash`、样本与变体；复制已有凭据至临时隔离存储，真实验证连接、读取样本、总结核对及独立作者。每模型最多10组，调用逐项记录，无订阅或其他模型回退。不能把独立作者输出当成聊天批准保存验收。当前样本、结果、失败及文学评价见[专项记录](../artifacts/style-imitation-audit/report.md)。

- `scripts/run-style-sampling-live.js aq|qing --top-p-only`：当前只允许DeepSeek/max的top_p对照；原none/温度入口已拒绝。测试代理统一禁用工具并核验实际请求、回显、输入控制及上游文本哈希。现有目录拒绝覆盖；既有复用来源、真实消耗与局限见[top_p审计](../artifacts/style-imitation-audit/top-p-2026-10-23/comparison.md)，不要以新目录或改名绕过实验预算。

## 写作流程与正常聊天边界验证（2026-10-24）

- `npm test -- test:writing-modes`：实际服务的Skill无隐式任务约束、无伪审查记录、有效Skill集合切换、显式范围和继续边界。
- `npm test -- test:writing-modes:ui`：构建后在静音隐藏Electron、真实App Server与本机模拟服务上，从编辑器右键去AI味走选区批准保存，再验证四类写作Skill中的普通交流/搜索/读取/角色卡拒绝重提/批准/重载及无Skill后续世界观编辑，最后验证总纲、独立审查和连续写作转换。
- `npm test -- test:writing-modes:live-ui`：隔离小说的原生DeepSeek子集，包含编辑器去AI味及四类Skill下的人设批准、读回和重载，一致性审查Skill额外拒绝重提。该子集不宣称覆盖所有模拟场景或文学质量。

实际结果与中间失败以[本批审计](../artifacts/chat-chain-audit/report.md#其他写作流程的聊天能力边界修复2026-10-24)为准。

## 通用聊天工具调用验证（2026-10-24）

- `npm test -- test:tool-calls`：RPC关闭/重启和单帧边界、thread/turn回执绑定、定向资源查询隔离、原生补丁错误后纠正，以及桥接工具名称/参数/结果往返。只使用本机模拟服务与隔离数据。
- `npm test -- test:tool-calls:ui`：构建后运行静音隐藏Electron，使用本机none-only模拟模型实际经过DeepSeek桥接，检查查询、错误纠正、运行中无关坏数据、拒绝重提、批准读回和重载。
- `npm test -- test:tool-calls:native-ui`：同流程的本机原生Responses对照。两个UI入口均禁止show/focus/activate，捕获保持隐藏。
- `npm test -- test:tool-calls:live-ui`：合成小说的真实DeepSeek查询/角色卡修改子集，使用max并逐轮断言。2026-10-24用户明确授权后已通过5组、4次聊天，含真实读取、拒绝重提、批准后仅人设变更、历史重载，以及重载后新聊天实际调用工具读回新值。仅使用获授权的隔离合成资料；不扩大到任意真实小说、全部工具/异常路径或写作质量验收。

新增专项已加入主集合入口，但本轮没有重跑整个主集合。当前证据、失败及未验边界见[工具调用审计](../artifacts/chat-chain-audit/report.md#通用聊天工具调用闭环排查与修复2026-10-24)。

模式工具矩阵入口：`npm test -- test:tool-calls:modes:ui`使用本机原生Responses夹具；`npm test -- test:tool-calls:modes:live-ui`使用已授权的隔离合成资料和真实DeepSeek/max。两者逐项检查角色扮演、小说写作/去AI味/大纲/一致性审查Skill及连续写作完成后的角色卡读取、拒绝重提、批准保存、历史重载和模型实际读回，最后切回普通聊天。连续写作通过真实用户请求建立，不注入内部任务约束。客户端必须隐藏静音、后台，不弹窗、不抢焦点、不打断用户；实际结果、失败及限制见本轮审计，不以入口存在表示通过。

资源与会话扩展入口：`npm test -- test:tool-calls:resources:ui`使用本机原生Responses夹具，`:resources:live-ui`使用获授权的隔离合成资料与真实DeepSeek/max。世界观正文、总纲、第1章正文分别走模式切换、对话切换、独立Electron进程旧会话恢复后的完整读取/拒绝重提/批准/读回，共9组；待批准时切走再返回检查确认不串对话，重启时不重写凭据/路由以核对既有原生线程续载。后台静音且隐藏窗口，两个阶段结束后清理共享隔离目录。实际失败、复测与边界见[资源与会话审计](../artifacts/chat-chain-audit/report.md#世界观大纲与章节正文的会话转换真实验证2026-10-24)，不以脚本存在或本机结果替代实模通过。

跨项目Luna入口需显式提供已安装匹配运行时的`MANA_LUNA_CODEX_BINARY`与`MANA_LUNA_CODE_MODE_HOST`，只接受gpt-6-luna/max，无升级或回退。测试使用两个隔离项目、隐藏静音窗口和两次独立Electron宿主；版本冲突及迟到帧为可重复的故障注入，模型生成与其余工具调用均真实。生产打包运行时不因此改变。

### 协同创作验证入口（2026-10-24）

`npm test -- test:cooperative-writing` 覆盖文风证据、权限视图、完整分页、构思/补读交接、原生同线程零工具、返修路由与额度；主集合已加入cooperative-writing.test.js。构建仍为`npx vite build`，正式批准/拒绝/重载复用角色UI入口，全程隐藏静音。

新增实模模式沿现有run-execution-principles-luna-live.js：`MANA_LUNA_COOPERATIVE_MATRIX=1`运行固定事实、两种架构和三种文风的重复对照；`MANA_LUNA_FULL_CHAIN=1`从真实采集UI开始，走独立演绎、拒绝、反馈重提、批准保存和重载。均须显式配置已安装运行时路径，核验gpt-6-luna/max，不回退其他模型。MANA_MATRIX_STYLE_REUSE只允许复用与本次真实来源hash一致的提取结果，须在manifest标明。内部测试使用MANA_COOPERATIVE_WRITING=1选择新场景协议，不改变旧冻结会话。

实模收据分别保留初稿、完整会话、构思、审查、返修版本、实际模型/档位、调用耗时及失败；接口未提供token/金额时明确记不可用，不虚构费用。矩阵的syntheticRecorder只能证明创作段，不能替代FULL_CHAIN。实际结果见本批审计，不将脚本存在等同通过。

供应商HTTP专项复用现有本地Key，仅向保存的对应供应商地址发送合成资料。凭据和模型激活写入隔离临时数据根，不修改用户活动连接；可通过MANA_HTTP_KEY_SOURCE_ROOT指定已授权的读取源。DeepSeek固定deepseek-flash/max，Kimi固定kimi-for-coding/原生默认，无其他模型回退。测试使用捆绑原生运行时，窗口隐藏静音。实际范围以本轮审计为准。

HTTP专项可选诊断：`node test/http-provider-cold-read.cjs`只调用已授权Kimi API，比较两个全新原生进程的真实读取；不是完整UI验收。`MANA_HTTP_TRACE_RESTORE=1`仅对Kimi恢复阶段增加测试透传，记录模型、工具名称、HTTP状态及公开输出项类型，不记录认证头、Key或推理内容。默认整链仍直接使用保存的供应商地址。恢复读取缺少真实证据时测试记录readFailures、继续覆盖后续操作并最终失败，不以继续运行豁免失败。

完整实模拒绝检查接受completed或interrupted两种结束状态，但必须有真实待批准差异、UI拒绝动作、宿主userRejection回执及正式资源未改变；不能仅因主模型结束就算拒绝通过。重新提交仍须新候选、新审查和新批准。

协同整链实模测试不论成功或失败，退出清理临时目录前均归档实际roleplay会话；拒绝断言必须有实际批准UI和宿主userRejection.changes，completed/interrupted均须核对真实收据。重提核验新session/代次/候选版本及原事件/见闻不变，不把无差异的失败任务当作已拒绝。


## 叙事状态协议7验收入口

- `npm test -- test:narrative-state`：状态投影、隐私、引用与前值、候选发布、动态人物、跨场景、窗口停滞、调用截止时间及额度切换反例。
- `npm test -- test:narrative-state:ui`：协议7后台隐藏静音的角色批准/拒绝/停止/读回、独立进程重启和三写作模式矩阵；可用`MANA_NARRATIVE_EVIDENCE_DIR`指定证据目录。
- `npm test -- test:narrative-state:live -- semantic`：明确授权后，优先Kimi k3.1-pro/max的个人语义组件。初始真值由夹具给定，不能报告为全链建场或正式保存验收。
- `npm test -- test:narrative-state:live -- chapter`：明确授权后，新隔离《红楼梦》第81回真实聊天链，整章45分钟总上限，明确额度耗尽才切Sol 6.1 medium。原生候选须先实际阅读，再通过同confirmationId的`approval-decision.json`批准/拒绝；不因进程退出或短稿而宣称目标完成。

真实入口使用现有凭据的临时隔离配置，不能修改用户正式模型选择，不恢复历史已停止实验。`semantic/scenes/chapter`证据分别记录；来源、型号、档位和实际调用均断言。默认新协议切换仍以本轮审计结论为准，安装包与跨平台另验。


## 内置Codex0.166.0验收（2026-11-04）

正式manifest固定0.166.0及六平台官方npm完整性值，使用匹配code-mode-host。实际Node24.19、122文件主集合、tool-calls关联集合、原生/桥接工具UI、26项模式工具矩阵、25项叙事/恢复/三模式、9场景资源矩阵及真实DeepSeek/max两宿主完整流程通过；本机未签名macOS arm64包内hash/架构/握手通过。完整结果见[升级审计](../artifacts/chat-chain-audit/report.md#codex-runtime-0166-2026-11-04)。

新增`npm test -- test:runtime-upgrade -- <旧版本codex绝对路径>`：在临时合成项目使用所给旧binary创建线程，再由当前staging恢复同一原生thread并实际MCP读回，拒绝下载或自动选择账号。实际0.153→0.166已通过；历史原始数据不参与测试。

当前完整用户流程优先执行`test:narrative-state:ui`、`test:tool-calls:native-ui`、`test:tool-calls:ui`、`test:tool-calls:modes:ui`和`test:tool-calls:resources:ui`；实模仍按统一基准与授权执行。上表旧`test:ui-e2e`/`test:writing-workflow:ui`在0.153和0.166均有现行契约不符的旧夹具失败，本轮保留并记为未通过，不能拿注册入口代表有效门禁。其余平台仅更新制品引用，未执行目标OS安装包或正式签名发布。
