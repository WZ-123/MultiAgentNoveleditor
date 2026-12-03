# 周边服务与安全边界

此页描述代码职责，不报告实时部署状态。旧文档中的 release-blocked、已轮换或已上线结论不能在没有新证据时继承。

## 反馈与同步

[反馈 IPC](../src/main/ipc/feedback.js) 收集用户反馈及按选项提供的附件，处理截图和敏感设置脱敏，写入 [feedbackOutbox](../src/main/store/feedbackOutbox.js)。[反馈同步](../src/main/sync/feedbackSyncWorker.js) 通过 [relayClient](../src/main/sync/relayClient.js) 异步提交；反馈 IPC 还支持列出、查询和重试。

本地 outbox 写入成功与远端飞书提交成功是两个状态。上传 checkpoint、重复 feedbackId、附件 hash 和重试结果应明确归属同一记录。未经实际同步回执不能显示远端成功。

2026-10-14：反馈 ID 在存储层及 IPC 提交/重试入口校验，只接受 1–128 位 ASCII 字母、数字、下划线、连字符且首位为字母或数字；拒绝索引名和 Windows 设备名。旧版正常生成的 `fb-时间-随机值` 格式保留。记录、索引和附件必须位于 outbox 的直接子路径，拒绝目录/文件符号链接及记录身份与文件名不符；扫描隔离非法或损坏记录，保留正常旧记录。

新反馈先写完整临时 JSON，再原子发布且不替换已有 ID；附件采用排他创建。重复 ID 返回失败并保留原内容，同一进程内存储变更串行执行以防索引更新丢失。失败发布清理本次附件和暂存文件，不留下半写入记录。清洗后重名的附件另取唯一名称。同步读取根据 feedbackId/fileName 重新计算路径并核对 localPath，通过不跟随符号链接的文件句柄读取；把已验证字节交给 Relay，避免再按不可信路径读取。路径安全错误为终止失败，不自动反复重试。桌面 preload 与 LAN bridge 均提供提交、列出、查询及手动重试，LAN 身份认证保持现有规则。

可重复回归入口为 `npm test -- test:feedback`（构造、同步与安全）和 `npm test -- test:feedback:ui`（构建与隔离 Electron 表单）。活动栏及聊天栏的“反馈”按钮打开同一表单，复用既有构造函数、IPC、outbox 和同步 worker。描述必填，日志与截图默认关闭、独立选择；选择日志前说明会附带最近对话、工具参数、正文及选区片段，关闭日志时不附带工具记录。日志模式兼容原生 assistant.toolCalls。打开时固定报告上下文，取消和 Escape 不提交，保存失败保留输入。

本地回执只表示本地保存。记录列表区分 pending、syncing、retryable_failed、failed_terminal；只有 sent 且有 remoteRecordId 才显示远端已收到。支持重开查看及手动重试，截图失败明确提示未附加，状态查询失败与保存结果分别显示。2026-10-17 在 macOS 上重新验证按钮、表单、四种附件组合、失败恢复与本机替身 HTTP 回执，当前结果及限制见 [合入记录](../artifacts/chat-chain-audit/report.md#dot-反馈入口修复检查与合入2026-10-17)。生产飞书、多设备 LAN 界面与安装包未验收。

Relay 的 Cloudflare / SCF 入口位于 [relay-worker](../relay-worker)，共享 relay-core 和 feishu-handlers。服务端配置与客户端公共配置分离；客户端不能携带飞书服务端 Secret 或旧共享认证密钥。具体 endpoint 和认证细节以共享核心及 contract tests 为准，不把密钥写进本页。

## 许可、更新与局域网

[license](../src/main/license) 负责许可验证与开发认证引导；[updater](../src/main/updater) 负责版本检查与下载。代码存在不能证明生产认证服务或发布源可用。

[remoteServer](../src/main/lan/remoteServer.js) 和 [ipcBridge](../src/main/lan/ipcBridge.js) 提供 LAN 访问；bridge 注册了处理器不等于这些处理器可向未认证远端开放。验收需覆盖访问码/会话、允许调用范围、文件访问、事件身份以及桌面和远端同时操作。

已配对的客户端调用 `import.resume` 或 `novel.enrichCharacters` 时，可以传入进度回调。宿主沿发起该操作的 `POST /api/rpc` 响应返回逐行 JSON。导入报告任务标识与状态，角色补全报告阶段、当前角色标识或总数。正文、模型输出和研究过程保存在原有宿主流程内。其他浏览器的公共事件订阅收不到这些进度。省略回调时，原有 JSON 回包继续生效。

断线后，宿主继续执行已受理的操作。浏览器重新连接后通过导入运行或项目的正式记录读取结果。中途回包结束且未收到最终结果时，桥接层会返回错误。回归覆盖配对客户端并发、另一个客户端的公共事件流、断开重连及旧客户端回包。[局域网任务进度测试](../test/lan-task-progress.test.js)

2026-10-20 周边安全整改后的当前行为：

- LAN 访问码认证按来源地址计数，连续 5 次失败后指数锁定（1 分钟起、封顶 30 分钟），锁定期间正确访问码同样拒绝；访问码比较使用哈希后的常数时间比较；表单分支请求体上限 64KB。
- LAN 文件通道在词法前缀检查之外追加符号链接真实路径解析，越出允许根即拒绝；`secrets.json` 与旧 `providers.json` 等凭据文件对 fs IPC 桥（桌面渲染进程与 LAN 一视同仁）整体拒绝读写删，凭据只走专用 secrets/配置通道。
- 测试逃生门（`MANA_AUTOMATED_TEST`、`--test-*`、`MANA_TEST_RENDERER_ROOT`）仅在未打包运行时生效；打包应用不再因环境变量跳过许可验证或替换渲染目录。
- `appConfig.save` 的读-改-写经队列串行化，并发保存不再触发 `storage_readback_mismatch` 或丢失补丁。
- 更新下载校验目标 URL 必须指向 github.com/githubusercontent.com，重定向响应检查状态码并有超时；缓存包仅在大小与发布元数据一致（发布方提供 `<asset>.sha256` 时再校验哈希）时才跳过重新下载；`shell.openExternal` 只放行 http(s) URL。发布流水线当前不产出校验和文件，哈希校验处于"有则验"状态。
- 离线许可租约额外校验本机时钟未回拨到最近一次成功验证之前（appConfig `license.lastAuthAt`），回拨后必须重新在线验证。
- 重复设置相同授权码保留内存访问令牌和有效离线租约；同码在线重试失败后，许可验证仍可回退到该有效租约。换码时先删除旧离线租约，再清除内存令牌并写新码。删除失败时保留旧状态；写码失败时旧码保留、旧租约已删除，重启后可重试换码。
- 授权码设置、会话交换、许可验证和访问令牌获取共享 `SessionManager` 的进程内串行队列。交换超时与取消覆盖响应正文读取，失败或取消后后续操作仍可执行。
- Relay 上游（飞书）终态错误以 `upstream_terminal` 返回客户端并直接落 `failed_terminal`，不再按 500 指数退避重试；409 映射为 `request_in_progress` 可重试；同一幂等键携带不同请求体返回 409 `idempotency_key_reused`，不再静默返回缓存结果。
- `appConfig` 的 `feishuSync` 只保留 enabled/endpointProfile/relayUrl/relayApiKey；旧直连字段（appId/appSecret/appToken/tableId）在保存与加载时剥离，凭据只存 secrets。

回归入口：`node test/perimeter-security-regression.test.js`（已加入主集合）；LAN 合同见 `test/chat-chain-lan.test.js`，relay 客户端映射见 `test/relay-client.test.js`。

2026-12-03 本批仅用离线 Node 24.19.0 执行 `license-session-storage-faults`（3/3）、`license-session-manager-regression`、`auth-verifier-timeout-regression` 和 `electron-security-regression`，四份均通过。覆盖了同码离线重用、换码删除失败后的重启重试、写码失败、共享队列在正文取消后的续行及预取消保护；未跑全套、界面、真实在线授权或安装包验收。

## 安全要求与操作边界

- 密钥只由宿主 secrets 与服务端环境持有；日志、截图、反馈、安装包和模型上下文必须检查敏感内容。
- 资源路径与项目目录关系必须验证；用户给出的导入正文、网页和模型输出均不能成为任意宿主命令。
- 提权、证书操作、生产发布、凭据轮换和历史重写是单独运维动作，不因读到知识库就自动执行。
- 发现泄漏后保留证据并安排撤销/轮换与清理；不要通过删除当前文件声称历史泄漏已解决。

可用扫描与发布入口见 [开发与发布](development-and-release.md)。本次知识库重建没有执行生产检查、密钥轮换、Git 历史改写或部署。
