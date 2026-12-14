# Sumitale 工程架构

本文面向参与 Sumitale 开发的协作者。普通使用者可先阅读根目录 `README.md`。

## 设计原则

- 本地优先：作品正文、设定库和 API Key 默认只保存在用户电脑上。
- Web 服务由 Node.js 运行，存储层支持本地 JSON 和 PostgreSQL。
- 数据兼容：旧作品缺少新字段时在读取阶段补默认值，不要求迁移脚本。
- 先验证再合并：语法、领域规则、数据读写和主要 HTTP 接口均由 `pnpm run check` 检查；浏览器关键流程由 `pnpm run test:e2e` 检查。

## 分层结构

```text
浏览器 public/
    │ HTTP + JSON
    ▼
server.js                 路由、静态文件、AI 服务编排
    ├─ src/domain.js      作品、章节、设定库和大胆程度规则
    ├─ src/continuity.js  事实库、章节记忆、冲突、生成记录与数据升级
    ├─ src/ai-providers.js OpenAI/DeepSeek 凭据隔离、模型发现和请求适配
    └─ src/storage.js     本地 JSON 数据读取、事务与原子写入
         │
         ▼
      data/db.json        本机私有作品数据
      data/covers/        本机私有封面图片
      data/wallpapers/    本机私有自定义工作台壁纸
```

`createAppServer()` 可由测试或未来的桌面宿主调用，直接执行 `node server.js` 则启动 Web 服务。桌面宿主的端口、数据路径和旧稿迁移约定见[后续桌面接入说明](FOUNDATION.md#future-desktop-integration)。

## 前端结构

- React 首页入口保留书架和新建作品。设置和作品工作台按路由加载，首页启动时无需下载手稿编辑器。

- `public/index.html`：页面语义结构、主界面和面板容器。
- `public/studio.js`：新版工作台的状态、接口调用、AI 对话、资料草案、富文本编辑和自动保存。
- `public/studio.css`：新版工作台的布局、主题变量和响应式样式。
- `data/covers/`：用户本机生成或迁移出来的作品封面，由 `/data/covers/...` 只读访问。
- `data/wallpapers/`：用户上传或由图片模型生成的工作台壁纸，由 `/data/wallpapers/...` 只读访问。

作品正文不写入前端文件；所有保存操作都经过 `/api/works` 写入本地数据库。新版启动后直接进入工作台，并恢复可用的最近作品与章节；失效的作品或章节 ID 会安全回退，不影响作品数据库。API Key 仅由本地服务保存，前端读取配置时不会获得明文 Key。

## 主要数据流

托管账号用 Supabase PKCE 确认和恢复身份。账号页与 React 共用中英文词条和结构化错误码。恢复码只在 HttpOnly cookie 中临时保存，输入有效新密码后通过 Supabase 一次性兑换。服务器使用兑换所得令牌更新密码，并在成功后撤销该账号的旧 Sumitale 会话。浏览器不接收供应商会话令牌。

注册前的短构想保存在同源浏览器存储中，有效期一小时。工作台回跳只带随机 `resume` 标识。创建作品时可提交 `resumeId`，服务端根据归属账号和标识生成固定作品 ID，使并发重试返回同一作品。创建成功后浏览器清理对应的本地记录。

1. 浏览器从 `GET /api/works` 获取作品摘要。
2. 进入作品后通过 `GET /api/works/:id` 读取完整章节和设定库。
3. 编辑操作通过 `PATCH` 保存；每个前端保存任务在创建时固定携带作品 ID（章节保存还携带章节 ID），切换作品后延迟请求只能写回原作品，不能污染新作品。存储层先写临时文件，再原子替换 `data/db.json`。
4. 旧数据库中的 base64 封面会在读取阶段迁移到 `data/covers/`，数据库只保留图片路径。章节插图也保存于该目录，文件名以 `illustration-` 开头，并在章节正文中用本地 Markdown 图片路径引用。
5. AI 生成封面使用独立的 `IMAGE_*` 图片接口配置：模型只绘制背景，服务端按 `coverStyle` 选择性叠加书名、类型标签、故事导语和作者署名，以保证中文标题准确可读。若四项均关闭，上传的成品封面会按原图保存，不产生重复水印。每部作品的 `coverHistory` 最多保留 16 个本地封面版本，生成和上传都会入库，可重新选为当前封面。
6. AI 写作从服务端重新读取作品、章节、已确认事实和最近章节记忆，并拒绝旧章节版本。新版和经典版的 `/api/tasks` 由同一逻辑读取本次目标和场景偏移。唯一且有效的场景提供视角与故事时间。跨场景、共享边界或锚点失效时，请求返回可确认错误。作者可以重新定位，或明确用 `chapterWide` 按章节资料生成。经典版的场景按钮也可提交 `sceneId`，服务端核对活动章节、锚点及目标范围。
7. 生成后先执行重复段落规则检测，再由当前 AI 模型做语义连续性审校；硬冲突最多自动重写两次，仍未解决时阻止写入并把全部问题交给作者。
8. 可接受结果先保存为生成记录。作者确认后，正文、章节记忆和生成状态在同一事务中写入；从正文提取的事实另做提案，由作者逐条确认后才进入 Canon。正式运行没有本地预设回答；`MOTAI_TEST_AI=1` 只允许自动化测试使用隔离桩。
9. `GET /api/backup` 将作品库、本地封面和正文引用的章节插图打包为 `.motai-backup.json`，不读取或导出 `.env.local`。每次首次保存以及其后满 12 小时会异步创建自动快照，保存到 `data/backups/`，只保留最新 7 份；自动快照失败不会阻断正文保存。
10. `POST /api/backup/restore` 先写入一个本地回退快照，再校验并恢复作品与封面；AI 配置不参与恢复。
11. 自定义工作台壁纸可经 `POST /api/wallpapers/upload`、`POST /api/wallpapers/generate` 保存到本机 `data/wallpapers/`；生成请求可携带当前 `workId`，服务端仅读取该作品的资料来决定画面气质，并禁止把文字绘进背景。偏好只保存图片路径，不保存 base64 数据。壁纸不参与小说备份。

设定库的 `characters` 与 `relationships` 使用可解析的文本约定：人物每行以“姓名：身份｜目标：…｜秘密：…｜成长弧：…”开头；关系每行使用“甲 -> 乙：关系｜状态：…｜矛盾：…”。前端的结构化人物卡、关系卡和箭头图都只从当前作品这两个字段构建，避免跨作品或泛化名称造成错误节点。设定库顶部的“从梗概到正文”路线根据梗概、设定、人物关系、章节规划和正文状态计算 5 步完成度；质量检查的每项问题带有前端导航动作，可将用户定位到项目梗概、人物关系、时间线或设定库字段。`chapter.planning` 保存当前章节的目标、场景、出场人物、冲突和钩子，时间线看板按章节状态展示这些数据；章节列表可通过 `PATCH /api/works/:id/chapters/:chapterId` 重命名，并可通过同一路径的 `DELETE` 删除，允许作品暂时没有章节。

`chapter.revision` 同时校验正文和可编辑章卡字段。旧客户端仍可同时发送章名和正文，旧版本请求收到 409。两个工作台仅提交编辑过的字段。作者明确替换另一窗口的正文时，`preservePreviousContent` 在同一个章节保存操作中保留旧正文版本。大纲页采用保存响应中的完整章节列表和 `structureRevision`，后续排序使用该结构版本。场景规划仍比较结构版本，简报排除项仍由 `canonRevision` 反映。只有正文变化会使已有章节记忆因正文过期而失效。

构思草案采纳时逐项检查生成时的 `before`，撤销时检查当前值与本次写入的 `after`，以及后续提案对同一字段的写入。冲突返回 `PROPOSAL_FIELD_CONFLICT`，`params.fields` 列出字段键。可用 `sectionKeys` 另发请求，只撤销选定的未冲突字段。新采纳记录以当时的作品 `rowVersion` 确定顺序，旧记录回退到 `appliedAt`。已有章节版本和生成记录继续读取原版本号，无需数据库迁移。
备份遍历当前章节、回收站章节和历史快照中的本地插图，同时收集封面历史。恢复时以图片内容的 SHA-256 和扩展名确定文件名，同步改写 Markdown、富文本图片和历史快照中的引用。导出和导入的成品上限均为 64 MiB，图片总量上限为 40 MiB。旧版 `motai-backup` 格式仍可导入。

完整导出发现缺失文件时返回 `BACKUP_FILES_UNAVAILABLE` 及文件清单。作者可用 `allowMissing=1` 下载可读内容，其中 `missing` 记录缺失项。恢复操作先为原作品库生成独立回退包，缺失历史时保留仍可打开的版本和正文。作品库提交仍采用存储修订号作并发检查。

### AI 文本用量

普通 JSON 请求和构思流式请求都先在当前账号的工作区检查预算并原子预留，报文大小加输出上限用于估计。结算时记录可用的供应商响应 ID、模型和实际 token 数。供应商缺报时保留预留并标记待核对。预留与实际用量均归到开始请求时的 `Asia/Shanghai` 自然日，跨午夜结束时仍沿用该账日。旧记录缺少账日时从合法时间戳推算，无法推算的记录单列。新图像调用单独标记，沿用独立的估算限制，图像价格和账单留待定义。

构思对话以账号范围内的请求 ID 防重复。同一对话的并发回复直接返回冲突。浏览器未收到终态时使用原请求 ID，随后可读回已保存的回复。OpenAI Responses 流在明确完成事件后才标为完成，Chat Completions 流使用完成标记并检查终止原因。提前断开、HTTP 200 内的失败事件和取消会留下已收到的片段。普通写作任务保存过的草稿也可从设置页查看和复制。

应用内手稿备份省略用量、额度及请求收据，新版仍读取旧备份并在恢复时保留现有账户记录。恢复使用同一份服务器数据库快照中的 `storeRevision` 校验，冲突时整个恢复请求失败，期间新结算或预留仍保留。包含用量记录在内的迁库或灾难恢复应使用完整 PostgreSQL 备份并核对计量，或在本地服务停止写入后复制原数据库文件。升级为新增 JSON 字段，无需 SQL 迁移。

## HTTP 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api` | 服务健康检查 |
| `GET/PATCH` | `/api/ui-preferences` | 读取或保存无敏感工作现场偏好 |
| `GET/POST` | `/api/works` | 查询或创建作品 |
| `GET/PATCH/DELETE` | `/api/works/:id` | 读取、修改或删除作品 |
| `GET` | `/api/works/:id/export?format=...` | 导出 Markdown、TXT、HTML、Word 或 PDF |
| `GET` | `/api/backup` | 导出完整作品库、本地封面和章节插图的备份包，不含 API Key |
| `GET` | `/api/backup/status` | 查询本地自动备份数量、保留策略和最后一次快照 |
| `GET` | `/api/backup/files/:name` | 下载当前账户的自动或恢复前快照 |
| `POST` | `/api/backup/restore` | 校验并恢复备份包，自动保留恢复前快照 |
| `POST` | `/api/works/:id/story-bible/generate` | 生成设定库 |
| `POST` | `/api/works/:id/story-bible/check` | 检查设定完整度、章节可执行性、题材一致性和人物关系格式 |
| `POST` | `/api/works/:id/cover/generate` | 生成封面 |
| `POST` | `/api/works/:id/cover/rebuild` | 保留当前背景图，按作者、导语和封面样式重新生成信息排版 |
| `POST` | `/api/works/:id/cover/upload` | 保存用户选择的 PNG、JPG 或 WebP 本地封面 |
| `POST` | `/api/works/:id/cover/select` | 从该作品封面历史中恢复一个版本为当前封面 |
| `POST` | `/api/works/:id/chapters/:chapterId/images/generate` | 按当前章节与设定库生成并返回可插入正文的章节插图 |
| `POST` | `/api/works/:id/chapters/:chapterId/images/upload` | 保存用户图片并返回可插入正文的章节插图 Markdown |
| `POST` | `/api/wallpapers/upload` | 保存用户添加的 PNG、JPG 或 WebP 工作台壁纸 |
| `POST` | `/api/wallpapers/generate` | 通过已配置图片模型生成并保存工作台壁纸 |
| `POST/PATCH/DELETE` | `/api/works/:id/chapters/...` | 管理章节 |
| `POST` | `/api/ai/write` | AI 写作 |
| `GET/POST` | `/api/ai/config` | 读取或保存本地 AI 配置（仅服务商和对应 Key） |
| `POST` | `/api/ai/test` | 从官方模型列表自动选择写作模型并做最小连接测试 |
| `GET` | `/api/usage` | 按账号读取当前上海账日、历史日和无账日历史，并分别列出结算与预留 |
| `POST` | `/api/works/:id/chats/:chatId/messages/stream` | 接收构思消息和请求 ID，以 SSE 返回增量、完成或带部分内容的失败 |
| `POST` | `/api/works/:id/chapters/:chapterId/generations/:generationId/accept` | 校验章节版本与冲突后原子写入生成正文 |
| `POST` | `/api/works/:id/canon-proposals/:proposalId/confirm` | 将作者勾选的事实写入 Canon |
| `POST` | `/api/works/:id/canon-proposals/:proposalId/reject` | 拒绝事实提案 |

## 测试边界

- `test/domain.test.js`：纯作品规则与旧数据兼容。
- `test/storage.test.js`：缺失数据库初始化、JSON 持久化和连续写入。
- `test/continuity.test.js`：数据升级、事实与章节记忆、硬冲突阻塞和事实提案原子应用。
- `test/ai-providers.test.js`：双 Key 隔离、模型发现、请求形状和响应解析。
- `test/server.test.js`：使用临时数据库启动真实 HTTP 服务，验证主页、作品生命周期、偏好和本地壁纸存储。
- `test/backup.test.js`：验证备份不包含 API Key、恢复保留回退快照、无效备份不破坏数据。
- `test/prompt-context.test.js`：验证设定库、当前章节规划与连续性提示会注入 AI 请求。
- `test/ai-context-api.test.js`：使用临时本地模拟 AI 验证设定库、正文、标题与封面接口的上下文传递。
- `test/chat-usage.test.js`：本地 HTTP 替身验证两种文本协议、额度拒绝、流结束和异常、取消、重试、并发与跨午夜结算。
- `test/hosted-usage.test.js`：使用 PGlite 和模拟登录验证普通账户计量隔离、旧账日兼容与手稿恢复时的并发结算保护。
- `e2e/studio.spec.js`：浏览器流程，覆盖新版工作台的核心作品、资料草案和正文 AI 交互。

所有测试只使用系统临时目录，不读取或修改真实 `data/db.json` 和 `.env.local`。

## 扩展约定

- 新的作品字段先在 `src/domain.js` 中定义默认值和归一化规则。
- 新接口应保持 JSON 错误格式 `{ "error": "说明" }`。
- AI 提示词可以调整，但不得绕过设定库上下文和大胆程度边界。
- 修改数据格式、路由或启动流程时，同时更新测试、README、`CHANGELOG.md` 和本文。
