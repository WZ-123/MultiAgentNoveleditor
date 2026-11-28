# 系统总览

工程分层、可生成的依赖图、各域状态所有者和治理进度见[架构治理记录](architecture-governance.md)。

## 产品与边界

这是 Electron 桌面小说工作台：React 界面管理项目、章节编辑、结构化资料、AI 聊天、导入合并、角色联网补全、模型配置和设置；主进程负责文件、持久化、原生 Codex 运行时和周边服务。还有可配置的局域网访问入口。

源码入口：[main.js](../main.js)、[preload.js](../preload.js)、[主进程初始化](../src/main/index.js)、[App](../src/App.jsx)。渲染层通过 `window.mana` 调用宿主 API。浏览器远程访问经 LAN RPC 进入宿主已注册的处理器，需受远程访问策略限制。

## 功能与实现归属

| 功能 | UI / 宿主入口 | 业务实现 |
| --- | --- | --- |
| 项目与章节 | App、WorkspaceSwitcher、ChapterEditor；ipc/novel | store/novels、store/novelData |
| 人物、世界、大纲、时间线、素材 | NovelDataBrowser、DataTabContent | novelData、mcp/novelResources |
| AI 聊天与原生编辑 | AiChatPanel；ipc/codex | codex-runtime/codexSessionService |
| 模型接入 | ProviderSettingsPanel；ipc/modelConfig | modelConfig、providerTemplates |
| 导入与冲突处理 | ImportNovelPanel、ImportMergePanel；ipc/import | importSaga、analyzer、mergeEngine |
| 角色联网补全 | CharacterEnrichPanel；ipc/import | characterEnricher、import/searchEngine |
| 本地检索 | SearchPanel | search/searchEngine、contextRetrieval |
| 反馈、同步、更新、远程访问 | 对应设置与 IPC | sync、license、updater、lan |

表内路径除 UI 外均相对 `src/main/`。详细语义分别由目录中的领域文档负责。

## 模型执行与存储链

```text
聊天 UI → preload / IPC → CodexSessionService → 官方 App Server → 模型供应商
                                             ├─ novel_tools MCP：读取与确定性检查
                                             └─ 原生 apply_patch：修改受控镜像
                                                  → 宿主批准与差异验证
                                                  → mutationService → 正式小说
```

MCP 不承担小说写入。`apply_patch` 修改的镜像不等于正式小说；正式保存以宿主提交和读回为准。

导入分析、角色资料提取等通过 [nativeProvider](../src/main/codex-runtime/nativeProvider.js) 调用同一服务的 `runOneShot`。业务代码可以安排分片分析和合并，但不能据此称系统拥有另一条旧 Provider/自研模型工具循环。联网抓取在应用业务模块中执行，与正式小说聊天中禁用模型网页工具是不同边界。

对话主模型负责理解、分析、创作、工具选择与结果检查，使用当前模型支持的最高思考档位。Codex 运行时保持线程、上下文、工具循环和原生补丁批准。应用提供项目工具并核验身份、资源版本、显式范围、差异批准、正式事务与保存读回；编辑器展示反馈、差异和正式内容并保护草稿。普通聊天直接进入主模型，不经过独立任务分类器或完整 JSON 表单门禁。具体边界以[运行契约](codex-native-runtime-contract.md)为准。

普通聊天发送入口已移除前置解析和固定多阶段调度；旧解析代码仅存于测试历史夹具，未接入生产。实际改动、验证失败与最新范围见聊天审计记录，历史测试不替代本轮验收。

## 状态归属

- 项目：小说注册表和项目目录；当前项目是 UI 状态，不能替代已经发起的任务目标。
- 对话：应用聊天记录保存用户可见分支与 `codexBinding`；原生线程保存模型执行历史。
- 对话树沿用应用消息父子关系，保存版本选择、文字修订与可撤销删除；切换/编辑后失效原生绑定并从当前路径重建上下文。具体操作语义统一见[运行契约](codex-native-runtime-contract.md#对话树操作2026-10-21)。
- 运行：`activeRuns`、`threadRuns`、`projectRuns` 与持久任务账本。
- 编辑：章节内容、版本、脏标记和光标/选区；它们不能自动成为写入授权。
- 模型：配置中的激活选择与验证结果；供应商能力不等于本回合已挂载能力。

当前这些状态之间仍有已知不一致，见 [缺陷清单](edge-cases.md)。本总览不宣称全链路已经闭合。

聊天修改的用户流程以运行契约“聊天修改的完整交付流程”为准：主模型可见反馈、候选独立审查/修订、差异批准、正式读回；拒绝确定收尾，保留候选供用户提出修改后重提。正文候选审查发生在提交批准前，不能仅保留可选的写后审查来替代。

角色扮演模式通过宿主独立身份运行器调度导演、角色及作者，沿用上面的正式保存链；它是用户选择的专用模式，不改变普通聊天的主模型职责。身份工具隔离、事件和记忆归属、继续与审查语义统一见[角色扮演契约](codex-native-runtime-contract.md#角色扮演多-agent2026-10-21)。
