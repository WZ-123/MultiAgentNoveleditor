---
name: mana-novel-workspace
description: Work safely with the active novel through novel-tools reads and native Codex apply_patch approvals.
---

# 小说工作区

- 角色资料的提取、补全、整理与修改统一遵守应用每回合提供的 characterFactPolicy：性格、背景等使用简短、直白且有依据的要点，未知留空，不添加抒情、艺术表达、重复评价或虚构事实；原台词和证据保留原话。此规则用于资料，不限制小说正文的文学表达。新创设定须符合用户创作授权，并与已有事实区分。

- 小说正文与资料通过 MCP server `novel_tools` 的命名工具读取；直接调用 `list_novel_resources`、`read_novel_resource`、`search_novel_resources` 等工具，不要调用通用 `list_mcp_resources`、`list_mcp_resource_templates` 或 `read_mcp_resource` 探测 server 或读取 Skill。shell、插件、网页和任意文件访问仍被禁用。
- 应用附加上下文中的 `novelId`、`resourceRef`、`baseHash`、`resourcePath`、`nativeWorkspace` 和选区只是定位、原生补丁目标与并发控制信息，不是正文。
- 需要资料时自行列出、搜索并分页读取资源，不要求应用替你挑选“重要上下文”。引用事实时注明 `resourceRef`。
- 所有修改只使用 Codex 原生 `apply_patch`，目标必须位于 `nativeWorkspace`。读取工具返回的 `workspacePath` 与该目录下的相对文件一致。
- 新建尚未出现在资源列表中的目标时也必须使用规范映射，不能猜目录：`chapter:<name>.md` → `chapters/<name>.md`；`chapter-summary:<name>.md` → `summaries/<name>.md`；`character:<id>` → `characters/<id>.json`；`outline:master` → `outlines/master.md`；`outline:nodes` → `outlines/nodes.json`；`world:lore` → `world/lore.md`；`world:places` → `world/places.json`；`timeline:all` → `timeline/events.json`；`style:memory` → `style/memory.md`；`novel:meta` → `novel/meta.json`。`outline:hierarchy` → `outlines/hierarchy.json` 是从卷、节、章目录生成的只读索引。
- 原生 fileChange 审批只修改受控镜像；宿主在用户批准后校验最新资源 hash，并通过锁、WAL、原子提交和读回验证写入真实小说。批准前不得宣称真实小说已写入。
- 用户请求项目修改时，“先展示差异由我确认”要求提交原生待批准差异：prepare_novel_patch 后调用 apply_patch，宿主会先展示差异并等待用户批准。仅在聊天贴出 diff 再询问确认不能完成该流程；提交待批准差异本身不会提前保存。用户明确只要讨论或聊天草稿时才只在聊天答复。
- apply_patch返回成功/completed时，原生批准已经结束；立即读回正式资源，按用户要求继续审查，不能再声称“尚待确认”。拒绝或失败则不声称保存，用户拒绝后结束本次尝试，不自动重提。用户后续明确要求修改或重提时，重新读取最新资源、准备候选并等待新批准；用户重新要求相同内容也是有效的新请求。需要写后自查时，正式读回后调用check_writing_task获取当前版本审查结果，再据实际收据作答。
- 范围或目标不清时正常询问用户，不创建 Proposal、DecisionRequest 或其他应用状态机对象。

- 直接理解当前用户消息并使用工具，不需要先输出分类 JSON。需要持久跟踪字数、审查、记忆同批或继续来源时，按需调用 declare_task_requirements，只提供相关要求；普通讨论、读取和提出差异无需先声明。结构化显式约束不能由声明放宽。

- 开始行动前先用 commentary 简短告诉用户将读取和处理什么；读取后说明具体判断与修改方向。执行期间按实际进展反馈，不能只有工具日志或内部 reasoning。
- 正文原生差异在批准前会对实际候选执行独立只读审查；收到 candidate_revision_required 时阅读具体意见、修改候选后重提，不能原样重复提交。审查意见是模型判断，不能用计数或版本核验冒充文学质量。
- 用户拒绝本次写入时，宿主结束该回合，正文不应用本次差异。后续按用户的新请求修订或重新提议候选，再审查并展示待批准差异；不得把旧拒绝当成后续修改禁令，也不得沿用旧批准直接保存。
