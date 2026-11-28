# 搜索路由

本页说明当前实现，是项目 search-routing 技能引用的领域文档。技能里的旧策略若与下列源码冲突，应先登记差异；不能把另一份描述当作已实现功能。

## 两类搜索

- 本地小说检索：[search/searchEngine](../src/main/search/searchEngine.js) 和 [SearchPanel](../src/components/SearchPanel.jsx)。模型还可使用只读 `search_novel_resources`；两者入口与返回结构不等同。
- 角色联网检索：[nativeCharacterResearch](../src/main/import/nativeCharacterResearch.js)、[culturalSphere](../src/main/import/culturalSphere.js)、[nativeResearchTools](../src/main/import/nativeResearchTools.js)。为角色补全提供网页证据，不是模型任意浏览能力。

## 本地搜索的结果与归属

`novel.search` 返回 `{ novelId, status, results, failures }`。status 为 complete、partial 或 failed；失败保留 scope、可确定的 resource、code 和 message。单章正文读取失败不吞掉其他文件的结果；所有所选检索范围都失败时明确失败。成功无匹配才显示普通“未找到”，部分失败同时展示未覆盖范围。preload 与 LAN 透传相同契约。

章节打开在现有App内绑定导航意图序号；最新点击才可激活标签及应用搜索选区，内容读取完成不自动获得导航权。资料页、设置页、现有标签、新建、关闭及项目重置均使旧导航失效；过期读取仍受原文件快照规则约束，但不能抢回活动页面。实际乱序UI、资料/设置/标签/项目及正常单次打开检查见[本批记录](../artifacts/data-import-safety-audit/report.md#其他交错统一修复删除恢复与搜索导航2026-10-20)。

面板按项目、查询、类别绑定响应，依赖变化及卸载使旧请求失去发布权。清空立即隐藏旧结果，迟到成功或错误均不改变当前状态。结果 target 带 novelId，面板及 App 导航均核对归属。角色进入 characters 页并按 ID 滚动聚焦命中卡片，世界观和时间线进入已有资料页。旧 `contextRetrieval.js` 与 `retrieve_context` 均已退役，不再属于此链路。验证见[本轮记录](../artifacts/data-import-safety-audit/report.md#卷节删除与本地搜索整改2026-10-20)。

本地时间线 JSONL 逐行解析向搜索报告物理行号。搜索显式开启记录校验：非对象、缺少事件身份/文本或检索字段类型异常报告 invalid_record，JSON 语法异常报告 invalid_jsonl；逐行隔离，全坏显示失败，与可读行混合则部分成功并保留有效邻居。可空标题、显式空值遮盖与旧格式 `event`/`title`、`involvedCharacters` 兼容；检索只做纯展示投影，不生成 ID 或时间，不改写原文件，也不收紧其他读取入口。章节与时间线各自统计失败，不能用共享数组长度判断单范围是否全坏。角色命中在保留高级编辑草稿、原始基线的前提下切到卡片，命中按 ID 聚焦；悬浮提示提供“返回草稿”，返回不重建基线或保存资料。资料草稿通知只同步文本及保存状态，不强行切回编辑；保存成功或版本冲突返回后均维持用户选定的卡片视图，失败反馈与返回草稿入口同时可见。针对反例见[修复记录](../artifacts/data-import-safety-audit/report.md#删除恢复与搜索导航闭环修复2026-10-20本轮实施)。

## 当前来源优先级

`sourcePriority` 当前按原作文化圈返回下表；虽然函数接收 userLang，其返回排序没有使用计算出的用户地区。

| 文化圈 | 默认来源顺序 |
| --- | --- |
| east-asian-cn | biligame → bangumi → moegirl → bing → wikipedia |
| east-asian-jp | bangumi → moegirl → wikipedia → bing |
| east-asian-kr | wikipedia → bangumi → bing → moegirl |
| western-en / global | fandom → wikipedia → moegirl → bing |
| 未知 | wikipedia |

这是模型研究的来源方向，不是应用逐站执行队列。具体检索语言、词语、选页和进一步查证由原生 Codex 结合作者资料判断，不能把界面语言当作原作语言。

## 检索、阅读与资料理解

所有角色补全共用 `researchCharacter` 和同一证据核对流程。应用不再负责逐站搜索、相邻文化圈回退、选择主页面、固定字段补源、姓名猜测或单页提取。作者限制、既有资料、来源原文与版本意见保持完整传递。

- Codex 订阅连接使用原生 live web search；这不构成测试调用订阅模型的授权。
- 官方 DeepSeek API 连接通过原生 Codex 的动态函数工具 `search_web`、`fetch_web` 调用官方 `/v1/tools/search` 和 `/v1/tools/fetch`。只复用当前 DeepSeek API 凭据，不换模型、不启用订阅、不将 Flash 未支持的服务器搜索当作已支持。宿主只运输完整实际 JSON 和网页正文，不选事实或解释版本。
- 其他 API 连接在同一原生工具接口下使用现有 Bing 搜索和通用网页读取运输。模型仍自主选择页面与换源；不运行旧角色搜索适配器的语义筛选与补源循环。

函数工具仅挂在独立只读研究线程，无小说写入工具。每个调用核对当前 thread/turn 归属，取消关闭网络请求。网页读取失败作为真实工具错误回给模型，由它选择其他来源；宿主不隐藏失败或反复请求同一页面。API 参数、HTTP(S) URL、凭据与请求超时等必要边界校验保留。通用搜索中的 Fandom、BWiki、Bangumi 也只保留原查询与站点限定方向，不再依赖旧人物参数或猜测人物直链。

成功读取的完整内容形成 URL 绑定证据块，搜索摘要和模型回答不作为网页全文。宿主逐字定位引文，原生 Codex 在同会话核对支持关系、版本和遗漏并修正，失败不交接待保存候选。作者引文与网页摘录分开；审阅、拒绝、并发版本、事务、恢复与正式读回沿[角色补全契约](character-enrichment-system.md)。

## 文化圈方向

确切注册作品名称使用 trim/lowercase 后整项匹配。注册映射是搜索偏好，`source:registry` 与 `originStatus:unverified` 不代表创作国已证明。未知作品仍沿应用既有只读来源判定，区分原作、改编和比较语境；不能确定保持 unknown，默认 Wikipedia。该文化圈判定不替代后续具体页面的版本理解。

查询别名属于带依据的模型意见，不能按单角色硬编码替换、相邻英文或作品首词猜原名。新研究直接由原生 Codex 在来源中识别别名，不借用无关任务的缓存。

当前实现、真实 API smoke、失败及完整流程验证范围见[审计报告](../artifacts/data-import-safety-audit/report.md)。修改文化圈映射或来源方向时同步本表、技能及路由测试，不分别维护另一套规则。
