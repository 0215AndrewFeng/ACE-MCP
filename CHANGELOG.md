# Changelog

本项目的重要版本变更记录如下。

## [4.10.12] - 2026-12-29

### 共享本机 MCP 服务

- 现有 Web 服务新增无状态 Streamable HTTP 端点 `/mcp`。多个会话可共用索引、搜索 Worker 和缓存，保留全部 17 个工具以及 stdio 启动方式。
- 新增 `ace-mcp-configure-codex --http`，支持自定义端口、自动备份和保留工具审批规则。切换后需要重载客户端。
- 仅监听回环地址，校验 Host、Origin 和 Bearer 令牌。HTTP 请求使用绝对项目路径，避免多个工作区误用服务端的当前目录。

## [4.10.11] - 2026-12-26

### 索引一致性与写入性能

- 分别记录词法和语义 FTS 行号，修复文件替换、删除及项目重建时的残留记录，减少重复扫描。
- 限定增量符号解析的项目范围，缩短写事务。维护任务串行交接租约，分批写入前核对所有权，无变化项目可跳过重复准备。
- 每个项目自动保留最近 100 条新写入的无变化成功事件，保留变更、删除和失败记录。

### 搜索、摘要与路由

- 按上下文参数隔离搜索缓存，校正符号片段的起止行号。跨项目检索复用一次全文匹配结果，减少重复计算。
- 修复中英文混合查询的候选遗漏和关联工作树重复计权。文件搜索与项目路由可分别设置评测通过率。
- 普通摘要刷新会重试失败、缺失或过期的模块，并从项目摘要中移除已删除的模块。

### 升级提示

- 升级后请重连旧版 MCP 客户端。首次为已有索引建立行号映射可能耗时，建议安排在空闲时段。
- 源码目录下的 `npm run maintenance:fts` 和 `npm run maintenance:history` 默认只读。检查结果后可按需追加 `-- --apply` 分批处理存量记录。

## [4.10.10] - 2026-08-28

### Summary key symbols and forced refresh

- 项目摘要不再用 `findDefinitions(projectId, "*")` 模拟符号枚举；存储层新增按路径和行号稳定排序、支持路径过滤的真实定义枚举，模块摘要可以获得实际 `keySymbols`。
- `generate_summary` 与 `POST /api/summary/generate` 新增 `force` 选项。强制模式完全跳过旧模块 content hash 缓存，重新生成全部模块与 architecture；普通模式继续复用未变化模块。
- `list_symbols` 未传 `namePattern` 时复用同一枚举接口，不再把 `*` 当作普通字符查询；维护脚本新增 `--force-summary`，并保持项目逐个处理。

### Validation

- 回归覆盖存储枚举与路径过滤、摘要关键符号、普通缓存命中、强制刷新、MCP/Web 参数透传，以及普通与强制后台任务去重隔离。
- 12 个低分或失败摘要使用强制模式修复，23 个缺失摘要顺序生成，35/35 均首轮成功；共生成 150 个模块、1381 个关键符号，0 failure marker。统一复评分中 35 个目标全部为 A（95.2-100）。

## [4.10.9] - 2026-08-27

### Summary-assisted project routing

- 自动项目路由复用已有 `.ace-mcp/summaries/project-summary.json`，把项目目录名、`architecture`、模块路径、模块描述和 `keySymbols` 转成有界的项目级路由词集合；自然语言业务问题即使没有同名代码文本，也可通过项目摘要形成候选。
- 摘要命中以 `summary` 来源作为附加路由证据，权重介于 lexical 与 symbol 之间，并继续与代码全文、符号、关键词覆盖、项目名 ownership 和 single/multiple/abstain 阈值统一评分；低覆盖摘要不会单独选中项目。
- 每个项目的摘要路由词按文件 `mtime` 和大小缓存在内存中，仅在摘要变化后重新读取；摘要缺失、超限、损坏或字段无效时静默回退到现有代码与符号路由，不在查询过程中调用 LLM 或自动生成摘要。

### Validation

- 路由回归覆盖摘要单独召回、缓存刷新、仓库名、完整关键符号、损坏摘要回退和低覆盖 abstain，并保留原有父子项目、混合 ASCII/CJK、公平召回、重复证据衰减和弱信号测试。

## [4.10.8] - 2026-08-14

### Added

- SQLite 搜索 reader 改为有限 worker pool；一次 worker 请求合并 lexical、semantic FTS、unicode、symbol、path 和 identifier boost 候选，并提供 active/pending/queueMs 诊断、队列上限、总 deadline、in-flight 复用及可重试 503 overload/timeout。
- `/health` 新增 search worker、startup maintenance queue、maintenance lease 和 watcher coverage 诊断；自动维护默认最多启用 8 个 root-only watcher，其余项目使用 `periodic-only` 覆盖。
- `release:benchmark` 增加真实 8/16/32 搜索并发和 during-index 门禁，覆盖 p50/p95/p99、吞吐、queueMs、超时、错误、非空稳定结果、health/resolve 响应及 watcher/lease 异常。

### Fixed

- watcher 创建和异步 `EMFILE` 失败采用 per-project single-flight、指数退避+jitter、重试上限与全局熔断，取消“索引后立即重建 watcher”的恢复热循环。
- startup/periodic 自动维护按有界低优先队列逐项目执行，显式索引可优先获取全局 slot，避免约 50 个项目启动时与前台查询争用。
- FTS5 的 `chunk_id` 为 `UNINDEXED` 字段，旧实现按 chunk 删除会重复整表扫描；现改为每文件、每张 FTS 表一次批量 `IN (...)` 删除。
- maintenance lease 使用独立控制 worker，并在每个持久化阶段前按剩余 TTL 主动续租和执行 fencing，长 SQLite 事务不再造成 lease 过期或误报 `Another process owns automatic index maintenance`。

### Validation

- 真实 49 项目 startup soak 在约 4 分 36 秒内完成 49/49，watcher 保持 8 active + 41 `periodic-only`，FD 从旧实现触发 `EMFILE` 的 256 上限降至约 27，lease 连续续租后正常释放且日志无新 watcher/lease 异常。
- 生产 SQLite 的 8/16/32 并发 idle p95 为 3312/1447/1534ms，during-index p95 为 1560/1879/1508ms；during-index health p95 为 2/7/1ms、resolve p95 为 17/71/12ms，timeout/error 均为 0，结果非空且稳定。

## [4.10.7] - 2026-08-11

### Codex sandbox initialization

- 新增全局命令 `ace-mcp-configure-codex`，原子且幂等地把 `~/.ace-mcp` 合并到 Codex `[sandbox_workspace_write].writable_roots`，保留已有 writable roots 和其他 TOML 配置。
- macOS 一键安装脚本检测到 Codex CLI 或现有 `~/.codex/config.toml` 时自动执行配置，避免 ace-mcp 首次创建或更新 `~/.ace-mcp/data/index.db` 时出现 `SqliteError: attempt to write a readonly database`。
- 配置器覆盖新建配置、已有 section、已有多行 roots、重复执行和损坏 TOML 拒绝覆盖；完成后明确提示重启 Codex 或重连 MCP。

### Release status

- package/runtime/macOS installer 和发布契约已更新到 4.10.7；source、tag 和发布资产状态以 release checklist 与远端实际结果为准。
- Windows 自包含 ZIP 仍需在 Windows x64 + Node.js 22 主机构建并完成 smoke 验证。

## [4.10.6] - 2026-08-11

### Cross-process index write coordination

- Web startup/periodic catch-up 和 watcher 自动索引现在持有可续租的 SQLite maintenance lease；lease 写入继续由独立 index worker 执行，多个进程不会再仅依赖进程内队列判断写入 ownership。
- stdio MCP freshness 检查发现有效的 Web maintenance lease 时不再启动第二个索引 writer，而是立即复用数据库中最后一次成功索引，查询可继续读取现有 SQLite/WAL 数据。
- lease 每 10 秒续租、60 秒过期；Web owner 异常退出或失去 lease 后，stdio 按需索引可自动恢复，不会永久跳过 freshness。回归测试覆盖独立 SQLite 连接、真实 worker IPC、startup catch-up 竞争和过期接管。

### Release status

- package/runtime/macOS installer 和发布契约已更新到 4.10.6；source、tag 和发布资产状态以 release checklist 与远端实际结果为准。
- Windows 自包含 ZIP 仍需在 Windows x64 + Node.js 22 主机构建并完成 smoke 验证。

## [4.10.5] - 2026-08-11

### Stable Git dirty reconciliation

- Git 增量索引不再把持续存在的 dirty 和 untracked 路径视为内容已经变化；这些路径现在与其他增量候选一样继续经过文件指纹校验。
- 周期性 `autoWatch` 校准会跳过指纹未变化的已索引文件，不再每 600 秒重建长期未提交的工作区；新增文件和指纹真实变化的文件仍正常索引。
- coordinator 回归测试同时覆盖已跟踪 dirty 文件和已建立索引的 untracked 文件。

### Release status

- package/runtime/macOS installer 和发布契约已更新到 4.10.5；source、tag 和发布资产状态以 release checklist 与远端实际结果为准。
- Windows 自包含 ZIP 仍需在 Windows x64 + Node.js 22 主机构建并完成 smoke 验证。

## [4.10.4] - 2026-08-03

### Bounded and failure-safe logging

- `logLevel` 现在在任何日志 I/O 前生效，`info` 配置不再把 debug 写进 NDJSON 文件；默认单文件上限 20 MiB，最多保留 3 个归档，主进程与 SQLite workers 使用原子 lock 文件协调轮转。
- 文件系统错误、循环 metadata 序列化和 stderr EPIPE 均在 Logger 边界内降级，不再从日志路径抛向 `uncaughtException`；macOS LaunchAgent 和 Linux systemd 默认设置 `ACE_MCP_LOG_TO_STDERR=false`，避免结构化文件日志与守护进程 stderr 重复写入。
- 根因复盘确认 2026-07-31 的异常增长来自 `stderr EPIPE -> uncaughtException logging -> shutdown logging -> launchd KeepAlive restart` 循环，而非正常索引吞吐；新增回归测试覆盖等级过滤、轮转上限、EPIPE 与不可序列化 metadata。

### Mixed-term project routing ownership

- 查询分析保留 `A转D` 等 ASCII/CJK 混合业务概念，并从项目路由词中移除 `to` 等英文停用词，避免关键实体退化成单字“转”和通用词满覆盖。
- 精确混合概念结合查询命中的仓库 basename 建立 ownership 锚点，并对共享非通用项目族片段且已有代码证据的兄弟仓库加权；复制枚举、测试夹具和泛化退规代码可保留为候选，但不会覆盖明确的仓库归属。

### Release status

- package/runtime/macOS installer 和发布契约更新到 4.10.4；source commit `358befe`、tag、`master` 和 Gitee Release tgz 已发布，公开下载 SHA-256 为 `f7cf82713674e13ae37686d7292c4932cb02688cafeb849e6a876f4f5fa431e7`。
- Windows 自包含 ZIP 仍需在 Windows x64 + Node.js 22 主机补充构建、原生依赖与 smoke 验证。

## [4.10.3] - 2026-07-24

### Fair and bounded project routing

- 全局 FTS 召回改为按项目窗口配额，每项目最多保留 20 条原始匹配；候选评分对同项目重复证据应用边际递减，使相同逻辑同时存在于大、小项目时能共同进入 `multiple` 候选，而不是被重复文件数量主导。
- SQLite 路由结果显式返回由 FTS highlight 计算的 `matchedTerms`，关键词覆盖不再依赖 32-token snippet 或普通 substring，避免远距离词漏计及 `preorder` 误算 `order`。
- 路由 IPC 将 query 限为 4096 字符、route terms 限为 32 个、identifiers 限为 16 个，term/identifier 单项限为 120 字符；候选最多返回 10 个、每项目最多输出 5 条证据，每条匹配文本限为 4096 字符，并在生成 snippet 前先收敛有界候选。

### Automatic project maintenance

- 自动维护会识别注册项目层级：拥有两个及以上已登记后代项目的聚合父目录不再启动 watcher、startup catch-up 或 periodic reconciliation，避免父目录与具体子项目重复扫描；单一嵌套子项目和显式父目录索引保持兼容。
- 项目拓扑在运行期变化时会刷新 ownership；删除子项目成功后立即触发刷新，刷新失败则保留 pending 供后续重试，且单调 refresh sequence 防止旧快照覆盖更新后的拓扑。watcher、排队任务和 in-flight 索引继续使用 generation/Promise identity 防止旧任务清理新状态。

### Git clean fast path

- periodic reconciliation 在 Git 状态与前后 HEAD 读取可靠、worktree clean、watcher active/clean 且没有失败或在途索引时，复用持久化提交元数据并跳过 source collection。
- startup、dirty/untracked/deleted、watcher inactive、Git 读取失败、HEAD 变化和历史索引失败仍走保守增量或全量路径；持久化文件失败会让所有 incremental 入口升级为 full，直到成功索引恢复一致状态。

### Independent index worker and phase diagnostics

- 索引侧 SQLite 删除、文件/向量批写、symbol graph 和 semantic index 操作移到独立 worker；构建产物使用 `worker_threads`，源码/dev/test 使用 `node --import tsx` IPC 子进程，并与搜索 worker 隔离。
- worker 请求具备 generation、request id、远端错误栈、idle shutdown 和有界关闭语义；`IndexCoordinator.close()` 停止接收新索引，并等待 active/queued 项目任务收敛后再终止 worker。
- SQLite search worker 的 pending request 绑定具体 worker identity；幂等 close 会立即拒绝新请求并等待全部 live/terminating worker 收敛，旧 worker 的迟到 error/exit 不会拒绝替代 worker 上的新请求或清除其状态。
- 项目 prepare 使用 worker-owned immediate transaction 原子更新状态并返回已有文件快照；主线程向量缓存失效使用 generation、`indexVersion` 和向量内容指纹隔离在途 HNSW load/build/save，磁盘清理不再同步扫描目录。
- `--warm` 现在会在 readiness 前完成向量缓存预载，并通过 coordinator-owned SQLite worker 补齐 semantic FTS；LaunchAgent 默认不启用该标志，正常启动路径不增加暖机等待。
- source parse 在 batch 间主动 yield，`/health` 分别报告 active/queued 索引的 `phase`、`origin`、进度、`queueMs` 和 `phaseElapsedMs`；完成事件补充 prepare/parse/write/vector/symbolGraph/semantic/finalize 等耗时。

### During-index benchmark and release status

- `release:benchmark` 现在以 `--smoke --during-index` 运行；必须观察到 active indexing，且只在 active 窗口收集至少 20 个 `/health` 和 20 个 `/api/projects/resolve` 样本，并对 p95 与请求超时执行失败门禁。
- package/runtime/macOS installer 和发布契约更新到 4.10.3；source commit、tag 和 `master` 已推送，Gitee Release、真实下载验证及 Windows 自包含产物仍待补齐。
- Windows 自包含 ZIP 仍需稍后在 Windows x64 + Node.js 22 主机上构建、运行原生依赖与 smoke 验证；Darwin 主机不宣称该产物已完成。

## [4.10.2] - 2026-07-22

### Automatic project routing

- 新增 `resolve_projects` MCP 工具和 `POST /api/projects/resolve`，使用一次有界的全局 FTS/精确符号查询对已索引项目排序，不再要求调用方先知道 `projectRootPath`，也不会逐项目触发 `ensureFreshIndex`。
- 项目路由返回 `single`、`multiple` 或 `abstain`，同时提供候选置信度、命中关键词和证据文件；弱通用词、无匹配和相近候选不会被静默强制选成一个项目。
- 路由默认排除不存在路径、非 ready 项目以及包含多个已登记子项目的聚合父目录；父子目录判断与 Web 全量索引保护复用同一核心规则。
- Web 项目范围默认使用自动识别；代码搜索和智能问答只在单项目高置信决策后复用现有单项目 API，手动项目路径保持最高优先级，多项目或证据不足时停止并显示解析状态。
- 新增项目路由 golden 指标，独立统计 decision accuracy、Top-1、Recall@3 和 MRR，不与单项目代码结果质量混为一个分数。

## [4.10.1] - 2026-07-21

### Reliable automatic index updates

- 文件监听从单一全局 watcher 改为按项目独立管理，支持同时监听多个已注册项目并按项目启停。
- watcher 使用 debounce、最大等待和 generation 追赶机制；索引期间再次发生变更时会串行补跑，避免复用旧 in-flight 结果后错误清除 dirty 状态。
- 新增全局索引并发上限，默认一次只执行一个项目索引，降低 SQLite 写锁、CPU 和 embedding 资源竞争。
- 常驻服务启动后先为有效注册项目建立 watcher，再后台串行执行增量 catch-up，并按周期校准；递归文件监听不可用时仍保留校准能力。
- 自动维护只由显式 `--web-port` 的 Web/守护进程承担；普通 stdio MCP 进程继续按请求增量索引，避免多个客户端进程同时监听并争抢 SQLite 写锁。
- `/health` 和 `GET /api/watch` 暴露每项目 watcher 状态，`/api/config` 暴露自动更新参数；删除项目会同步停止对应 watcher。

### Project lifecycle and documentation

- 新增正式的项目删除 API，在删除已注册项目时协调进行中的索引、watcher 和搜索缓存，避免删除后被后台任务重新注册。
- Web 项目管理使用后端删除 API 清理索引数据，不再只移除浏览器本地记录。
- 新增独立架构图，集中展示 MCP、Web、索引、搜索、存储和外部模型之间的运行关系。

### Self-contained Windows package

- Windows x64 ZIP 直接包含 Node.js 22、裁剪后的生产依赖和与运行时 ABI 匹配的 `better-sqlite3` 原生二进制，用户解压后即可启动，无需 Node/npm/Visual Studio Build Tools。
- `ace-mcp.cmd`、`ace-mcp-web.cmd`、`start-web.cmd` 和 `doctor.cmd` 全部使用包内运行时；旧 `install.cmd` 兼容入口改为纯离线自检。
- 构建阶段的 Unix `cp` 改为跨平台 Node 文件复制脚本，原生 Windows 环境可以直接执行 `npm run build`。
- `release:smoke` 新增无 Node/npm PATH 的 Windows ZIP 启动验证；doctor 将 npm 缺失降级为不影响运行时的警告。

## [4.9.11] - 2026-07-03

### Runtime data health diagnostics

- `/health` 新增 `dataHealth`，在保留轻量健康检查的同时识别注册项目路径丢失和项目列表读取失败等 degraded/repairable 状态。
- 项目画像新增 `dataHealth`，当项目统计、向量覆盖或文件列表读取失败时返回可修复状态和建议，而不是直接 500。
- 数据健康建议覆盖检查项目路径、运行 `ace-mcp --doctor`、重新全量索引和预热向量索引，帮助定位“服务还活着但数据不可用”的问题。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.9.11。

## [4.9.10] - 2026-07-03

### Web query task templates

- Web 智能问答和代码搜索输入框下方新增常用模板按钮，覆盖查调用链、查影响面、找潜在 bug、补单元测试和梳理业务流程。
- 模板点击只填充对应输入框并聚焦，不自动触发搜索或问答，保留用户二次编辑空间。
- 模板行为为纯前端输入体验增强，不改变后端 API、索引、搜索排序、LLM 请求参数或 MCP 工具契约。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.9.10。

## [4.9.9] - 2026-07-02

### Editable context bundle task draft

- Web 搜索结果摘要区和 QA 来源卡片的上下文包工具栏新增任务说明输入框，可在复制多文件上下文前补充具体任务意图。
- 新增“解释这段逻辑”“找潜在 bug”“生成修改方案”“补测试”预设任务草稿，点击后仍可继续编辑。
- 复制上下文包、发送到 Codex、发送到 Claude 会复用同一个任务说明，并把它放在 Markdown 顶部，减少 Agent 接手时的意图丢失。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.9.9。

## [4.9.8] - 2026-07-02

### Result context bundle

- Web 搜索结果摘要区和 QA 来源卡片新增“加入上下文包”选择框，可勾选多个结果后一次性复制 Markdown 上下文包。
- 上下文包包含项目根目录、绝对路径、`path:line` 引用、代码片段、命中原因、分数和 matched tokens，方便交给 Codex/Claude 继续分析。
- 新增“复制上下文包”“发送到 Codex”“发送到 Claude”批量交接按钮，全部只复制文本，不执行本机 agent CLI。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.9.8。

## [4.9.7] - 2026-07-02

### IDE / Agent jump actions

- Web 搜索结果摘要区和 QA 来源卡片新增“复制绝对路径”，基于当前项目根目录和结果相对路径生成可直接使用的本机路径。
- 新增“打开 VS Code”和“打开 IDEA”按钮，分别生成 `vscode://file/...` 与 JetBrains IDEA deep link，直达命中文件行。
- 新增“发送到 Codex”和“发送到 Claude”按钮，复制包含项目根目录、文件行号和代码片段的交接提示词，不直接执行本机 agent CLI。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.9.7。

## [4.9.6] - 2026-07-02

### Lazy context preview

- Web 搜索结果摘要区和 QA 来源卡片新增“更多上下文”，点击后才调用 `/api/file-snippet` 拉取命中行前后代码。
- metadata 模式结果不带 snippet 时也能按文件路径和行号懒加载源码上下文，不增加默认搜索响应体积。
- 懒加载上下文复用现有高亮和行号渲染，失败时在卡片内显示错误并支持重试。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.9.6。

## [4.9.5] - 2026-07-02

### Search result actions

- Web 搜索结果摘要区和 QA 来源卡片新增复制操作：复制文件路径、复制 `path:line` 引用，以及在有 snippet 时复制代码片段。
- 搜索结果命中解释区新增“展开全部 / 收起全部”，可批量控制“为什么命中”标签显示。
- metadata 模式结果即使没有 snippet，也保留路径和引用复制能力，不改变搜索排序、索引、原始 JSON 输出或后端 API。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.9.5。

## [4.9.4] - 2026-07-02

### Search result match explanations

- Web 搜索结果摘要区新增“搜索结果命中解释”，展示前 5 条结果的命中来源、路径、符号、片段、关键词覆盖和分数。
- 问答参考代码来源卡片同步展示“为什么命中”标签，直接复用搜索结果的 `reason`、`score` 和 `explanation` 元数据。
- metadata 模式下仍可看到命中解释，不改变搜索排序、索引、原始 JSON 输出或后端召回逻辑。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.9.4。

## [4.9.3] - 2026-07-02

### Profile repair result visibility

- 搜索画像一键修复完成后，Web 结果区展示修复结果摘要，包括动作类型、任务状态、耗时和画像前后差异。
- 新增画像前后对比，覆盖文件数、代码块数、符号数、向量覆盖和摘要状态，方便判断修复是否真正生效。
- `REVIEW_FAILED_FILES` 渲染为失败文件明细面板，展示文件路径、错误信息，并提供复制路径按钮。
- 原始 JSON 输出保持不变，便于需要排查细节时继续查看完整响应。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.9.3。

## [4.9.2] - 2026-07-02

### Project profile one-click fixes

- 搜索画像诊断建议改为可点击操作，用户可从画像结果区直接触发对应修复动作。
- `RUN_FULL_INDEX` 提交全量索引任务并轮询完成，`GENERATE_SUMMARY` 提交摘要任务并轮询完成，`WARM_VECTOR_INDEX` 调用向量预热接口。
- 修复动作完成后自动刷新任务中心和项目搜索画像，减少手动切换按钮和重复刷新。
- `REVIEW_FAILED_FILES` 可直接展示最近索引失败文件列表，便于快速定位失败原因。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.9.2。

## [4.9.1] - 2026-07-02

### Project search profile diagnostics

- 新增 `GET /api/project-profile`，聚合项目索引数量、语言分布、摘要状态、向量覆盖、最近索引事件和项目状态。
- 项目画像返回确定性召回诊断建议：未索引提示全量索引，缺摘要提示生成摘要，向量缺失提示预热向量，符号缺失提示重新索引，索引失败提示检查失败文件。
- Web 项目管理区新增“搜索画像”按钮，结果摘要区展示文件、代码块、符号、语言、摘要、向量覆盖和最近索引卡片。
- `/health` 继续保持轻量，不读取 per-project 深度统计；画像诊断集中在项目详情 endpoint。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.9.1。

## [4.8.10] - 2026-07-01

### Release secret guard

- 新增 `scripts/check-secrets.mjs` 和 `npm run security:secrets`，检查 `GITEE_TOKEN` 等环境变量值是否误入项目文件、打包产物或 git history。
- secret scan 默认覆盖工作区文件、`ace-mcp-${version}.tgz`、`ace-mcp-v${version}-win-x64.zip` 与 `git log --all`，输出只显示 `redacted`，不打印真实 token。
- `release:check` 在生成 tgz 与 Windows zip 后自动运行 `security:secrets`，把泄漏检查纳入发版门禁。
- Windows zip 打包清单包含 `scripts/check-secrets.mjs`，release checklist 与 README 补充发布前安全检查步骤。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.8.10。

## [4.8.9] - 2026-07-01

### Gitee release publish automation

- 新增 `scripts/publish-gitee-release.mjs` 和 `npm run release:publish`，使用 `GITEE_TOKEN` 调用 Gitee OpenAPI 创建或更新版本 Release。
- 发布脚本会校验 `v${version}` git tag、`ace-mcp-${version}.tgz` 与 `ace-mcp-v${version}-win-x64.zip`，降低错包上传风险。
- 重复发布时会删除同名旧附件后重新上传 tgz 与 Windows zip，避免 Gitee Release 残留旧产物。
- 上传完成后默认调用 `scripts/verify-release-assets.mjs`，确认 tag、tgz、Windows zip 与 macOS installer 下载链路可访问。
- README、Windows README、release checklist、ROADMAP、发布契约测试与版本号更新到 v4.8.9。

## [4.8.8] - 2026-07-01

### Install release closure

- README 的 macOS 一键安装命令改为固定 tag 来源：`raw/v4.8.8/scripts/install-macos.sh`，避免 `master` 后续变化影响历史版本安装。
- 新增 `scripts/verify-release-assets.mjs` 和 `npm run release:verify-assets`，可验证 Gitee Release tag、tgz、Windows zip 与 tag 下 macOS installer URL 是否可访问。
- release checklist 补充发布后下载链路验证步骤，并在包内容检查中覆盖 release asset verifier 脚本。
- 发布契约测试新增固定 tag 安装命令和 release asset verifier 断言，防止后续版本遗漏安装闭环。
- README、Windows README、release checklist 与版本号更新到 v4.8.8。

## [4.8.7] - 2026-07-01

### macOS quick install

- 新增 `scripts/install-macos.sh`，支持 macOS 用户通过一条 `curl` 命令安装 Gitee Release tgz 包。
- 安装脚本会检查 macOS、`curl`、Node.js/npm 版本，Node 缺失或版本过低时优先尝试 `brew install node@22`。
- 安装完成后自动运行 `ace-mcp --version` 与 `ace-mcp --doctor`，帮助新用户确认环境是否可用。
- README 新增 macOS 一键安装段和依赖需求清单，说明 Node.js、npm、curl、Homebrew、Xcode Command Line Tools 的用途和获取方式。
- release checklist 和发布契约测试新增 macOS 安装脚本静态校验，避免后续发布漏带脚本或文档命令。

## [4.8.6] - 2026-07-01

### Task dedupe and cancel

- 长任务支持 active key 去重：同一项目、同一类型、同一索引 mode 的运行中任务会复用已有 `taskId`，避免重复点击触发重复 index/summary。
- 任务状态新增 `canceled`，`POST /api/tasks/:taskId/cancel` 可取消 active task；已完成任务返回 `TASK_NOT_CANCELABLE`。
- 被取消任务即使底层异步 work 随后 resolve/reject，也不会再覆盖为 succeeded/failed。
- Web 任务中心为 running task 增加取消按钮，并支持筛选 `canceled` 状态。
- `.gitignore` 正式忽略仓库内本地运行目录 `/.ace-mcp` 与 `/.codex`，减少维护和发布时的工作区噪音。
- 新增 Web route 与静态契约测试，覆盖重复提交复用、取消状态、取消接口和任务中心取消控件。
- README、Windows README、release checklist 与发布契约测试更新到 v4.8.6。

## [4.8.5] - 2026-07-01

### Web task center

- Web 右侧新增任务中心，展示最近 `index` / `summary` 任务的项目路径、状态、耗时、开始/结束时间。
- 任务中心支持按类型、状态和当前项目过滤，失败任务直接展示错误信息，成功任务可展开查看精简结果。
- `GET /api/tasks` 新增 `type`、`status`、`projectRootPath` 查询参数，`GET /api/tasks/:taskId` 继续返回完整任务详情。
- index/summary 提交和轮询过程中会自动刷新任务中心，`/health.tasks` 仍保持 active-only 轻量状态。
- 新增 Web route 与静态契约测试，覆盖任务过滤、详情返回和任务中心 UI/JS 函数。
- README、Windows README、release checklist 与发布契约测试更新到 v4.8.5。

## [4.8.4] - 2026-06-30

### Async index tasks and unified task center

- `POST /api/index-project` 改为后台异步任务：通过 Web/API 触发 full/incremental index 时快速返回 `202`、`taskId` 和 `taskUrl`。
- `/api/tasks` 现在统一承载 `index` 与 `summary` 任务历史，成功任务保留索引/摘要结果，失败任务保留错误信息。
- Web 索引按钮、添加项目、项目选择后的预加载和启动预加载都改为提交 index task 后轮询完成，再更新项目列表与文件数。
- `scripts/reindex-projects.mjs` 的 full index 阶段也改为提交 index task 并轮询完成，后续 summary 阶段复用同一个 task polling。
- Web full index 的聚合父目录确认保护仍在任务创建前执行，拒绝时不会污染任务列表。
- 新增 Web 路由测试覆盖 index task 快速返回、成功结果、失败状态和父目录 guard。
- README、Windows README、release checklist 与发布契约测试更新到 v4.8.4。

## [4.8.3] - 2026-06-30

### Async long tasks

- `POST /api/summary/generate` 改为后台异步任务：请求会快速返回 `202`、`taskId` 和 `taskUrl`，索引刷新与摘要生成都在后台执行。
- 新增 `GET /api/tasks` 与 `GET /api/tasks/:taskId`，可查询 summary task 的 `running/succeeded/failed` 状态、耗时、结果或错误信息。
- 长任务 tracker 从仅展示 active task 升级为保留有界内存历史，成功任务保留摘要输出信息，失败任务保留错误 message/code。
- Web 生成摘要按钮会先显示 accepted task，再自动轮询到最终成功/失败；状态条继续通过 `/health.tasks` 展示运行中的索引/摘要数量。
- `scripts/reindex-projects.mjs` 的 `--summary` 改为提交异步摘要任务并轮询完成，避免客户端持有分钟级 HTTP 请求。
- 新增 Web 路由测试覆盖异步摘要快速返回、成功结果轮询和失败状态保留。
- README、Windows README、release checklist 与发布契约测试更新到 v4.8.3。

## [4.8.2] - 2026-06-30

### Long task visibility and safe maintenance

- `/health` 新增 `tasks` 字段，摘要生成期间会显示 active summary task 的项目路径、开始时间和已耗时，排查长任务时不再只能 tail 日志。
- Web 全量索引对包含多个已登记子项目的父目录增加确认保护，直接 full index 聚合目录会返回 `PARENT_DIRECTORY_REQUIRES_CONFIRMATION`，页面二次确认后才继续。
- 新增 `scripts/reindex-projects.mjs` 和 `npm run maintenance:reindex`，支持逐项目 full index、可选 `--summary`、`--dry-run`、跳过 missing/聚合父目录并输出最终报告。
- Windows zip 发布包包含新的维护脚本，发布契约测试覆盖脚本参数、父目录确认字段和 Web 状态栏任务显示。
- README、Windows README、release checklist 与发布契约测试更新到 v4.8.2。

## [4.8.1] - 2026-06-29

### Java annotation and interface entry recall

- Java adapter 新增 Spring mapping 注解路径提取：`@RequestMapping`、`@GetMapping`、`@PostMapping`、`@PutMapping`、`@DeleteMapping`、`@PatchMapping` 中的 path 会作为可搜索 usage 写入索引。
- Controller 类级路径与方法级路径会合并为完整入口，例如 `/api/refund` + `/apply` 可通过 `/api/refund/apply` 搜到对应 Controller 方法。
- Java 字段类型现在参与方法调用解析，`refundService.submitRefund()` 可解析到 `RefundService.submitRefund` 这类字段接口调用。
- Java 实现类方法会记录接口方法候选，`find_definition` / `find_callers` 查询接口方法时能同时带出实现方法和上游调用。
- 新增 Java adapter 与端到端搜索工作流测试，覆盖 Spring 注解路径、接口方法实现定位和 Controller 调用链召回。
- README、Windows README、release checklist 与发布契约测试更新到 v4.8.1。

## [4.7.12] - 2026-06-29

### Web runtime visibility and request parameter echo

- Web 页头新增服务状态条，自动从 `/health` 展示当前版本、watch 状态、已就绪/总项目数和最近索引时间。
- 搜索、代码片段和 QA 高级选项的 bounded numeric 输入新增“当前 / 最大”动态提示，点击“最大”或手动输入后会同步更新。
- QA JSON 与 SSE 响应新增 `request` 字段，回显后端解析和 clamp 后的实际 `maxSources`、`maxContextTokens`、`maxTokens`、`timeoutSeconds`、`retries`、`contextMode` 等参数。
- Web QA 完成后在答案下方展示本次实际请求参数，便于判断答案不完整是召回、上下文预算、输出 token 还是超时配置导致。
- 新增 Web 静态契约、请求解析和 Web app 级测试，防止页面控件与后端实际行为再次脱节。
- README、Windows README、release checklist 与发布契约测试更新到 v4.7.12。

## [4.7.11] - 2026-06-29

### Larger snippet/context limits and complete max shortcuts

- `includeContextLines` 共享上限从 200 提升到 500，MCP schema、Web 请求解析和前端输入限制继续使用同一常量。
- Web 搜索高级选项新增“结果数量”最大按钮，原“上下文行数”最大按钮切到 500。
- Web 智能问答高级选项为 `LLM 最大输出`、`超时时间`、`失败重试次数` 补齐“最大”按钮；参考代码数量和上下文预算的最大按钮保持不变。
- Web 智能问答会把 `失败重试次数` 发送到后端，非流式和流式 LLM 调用都会在开始输出前按该值重试可恢复错误。
- 文件片段范围继续提供“最大”按钮（起始行 1、结束行 999999，由后端按实际 EOF 钳制）。
- 新增请求校验和 Web 静态契约测试，覆盖更大的上下文窗口和所有 bounded numeric 最大快捷按钮。
- README、Windows README、release checklist 与发布契约测试更新到 v4.7.11。

## [4.7.10] - 2026-06-29

### Vue Options API data/props property extraction

- JavaScript adapter 在 `.vue` 的 Options API 中提取 `props` object/array 形式和 `data()` 返回对象字段为组件内 `property` 符号，保留原始 SFC 行号。
- 状态字段使用组件限定全名，例如 `Navbar.currentLang`、`Pagination.total`、`Pagination.hidden`，可被 `find_definition` 和 symbol 搜索命中。
- 模板 usage 继续保持 ownerless，因此 `v-model="currentLang"`、`:total="total"`、`{{ hidden }}` 等能被 `find_references` 召回，但不会污染 `find_callers`。
- 新增 JavaScript adapter 与 workflow 回归测试，覆盖 props object/array、data return object、模板 reference 和 caller 噪音控制。
- 使用真实 Vue 2 项目验证：315 个文件索引成功，`Navbar.currentLang`、`Pagination.total`、`Pagination.hidden` 均可查定义与模板引用，property 查询无模板 caller。
- README、Windows README、release checklist 与发布契约测试更新到 v4.7.10。

## [4.7.9] - 2026-06-29

### Vue Options API symbol extraction

- JavaScript adapter 在 `.vue` 的 `export default {}` 中提取 `methods`、`computed`、`watch` 和常见生命周期函数为组件内 `method` 符号，保留原始 SFC 行号。
- 组件名优先使用 Options API 的 `name` 字段，缺失时回退到 `.vue` 文件名；符号名形如 `EndorseLookup.search`、`Navbar.changeLanguage`。
- 模板/markup usage 继续保持 ownerless，因此 `find_references` 能把 `@click="search"`、`@change="changeLanguage"` 解析回 Options API 方法定义，同时不把模板行注入 `find_callers`。
- 新增 JavaScript adapter 与 workflow 回归测试，覆盖 Options API `methods/computed/watch/lifecycle`、模板引用解析和 caller 噪音控制。
- 使用真实 Vue 2 项目验证：315 个文件索引成功，`src/views/endorse-lookup/index.vue` 的 `search` 和 `src/layout/components/Navbar.vue` 的 `changeLanguage` 均可查定义与模板引用，`mounted -> search` caller 可解析。
- README、Windows README、release checklist 与发布契约测试更新到 v4.7.9。

## [4.7.8] - 2026-06-26

### Snippet/context maximum controls

- `includeContextLines` 共享上限从 50 提升到 200，MCP schema 与 Web 请求解析继续使用同一常量，Web 传入超大值会钳制到 200。
- Web 搜索选项的“上下文行数”新增“最大”按钮，文件片段查看的行号范围新增“最大”按钮（起始行设为 1、结束行设为 999999，由后端按实际 EOF 钳制）。
- Web 智能问答高级选项新增 `maxContextTokens` 输入，默认 48000、最大 200000，并在 SSE 请求中传给后端，配合“参考代码数量”最大按钮减少大接口漏代码风险。
- 新增请求校验、共享 schema 与静态前端契约测试，覆盖更大的上下文窗口和最大快捷按钮。

## [4.7.7] - 2026-06-26

### Vue/Svelte template usage extraction

- JavaScript adapter 在 `.vue` `<template>` 中抽取组件标签、`@event` / `:prop` / `v-*` 指令表达式和 `{{ interpolation }}` 标识符，作为 `usage` 参与引用检索。
- `.svelte` markup 中的组件标签、`on:` / `bind:` / 普通 `{expression}` 和 `{#if}` 等块表达式会作为 `usage` 索引，保留原始 SFC 行号。
- 模板/markup usage 不设置 `ownerSymbol`，因此 `find_references` 能召回模板引用，但不会污染 `find_callers` 调用图。
- 新增 Vue/Svelte adapter 单测和 workflow 测试，覆盖 Vue 指令修饰符、小写注册组件、Svelte event/bind/brace 表达式，以及 reference 可查但 caller 不出现。
- 使用真实 Vue 项目验证：315 个文件索引成功，`find-references toggleSideBar` 命中 `Navbar.vue` 模板事件，`find-callers toggleSideBar` 未产生模板 caller。
- README、Windows README、release checklist 与发布契约测试更新到 v4.7.7。

## [4.7.6] - 2026-06-25

### Vue/Svelte SFC script extraction

- JavaScript adapter 支持 `.vue` / `.svelte`：仅保留 `<script>` / `<script setup>` 块交给现有 TS/JS AST 分析，避免 template/style 中看起来像代码的文本被误索引。
- SFC 脚本提取使用等长虚拟源码，symbols、imports、usages 的行号保持为原始组件文件行号，源码跳转和调用图定位不偏移。
- 默认 `textExtensions` 与测试环境加入 `.vue` / `.svelte`，SFC 文件会被收集为 `javascript` 语言文件，继续复用既有 JS/TS resolver、import alias、导出实例类型传播和调用图逻辑。
- 新增 JavaScript adapter 单测和端到端 workflow 测试，覆盖 Vue `<script setup lang="ts">`、Svelte `<script lang="ts">`、style/template 噪音隔离、跨文件 caller 解析。
- README、Windows README、release checklist 与发布契约测试更新到 v4.7.6。

## [4.7.5] - 2026-06-25

### Markdown symbol extraction for docs/RAG recall

- Markdown adapter 不再是空实现：`#`~`######` 标题会被索引为 `section` 符号，保留层级 `fullName`、父级 `containerName`、文档 `modulePath` 和稳定 canonical section path。
- fenced code block 内的代码标识符会写入 `symbol_usage`，用于 `find_references` 把代码定义反查到文档示例；dotted 调用只保留一条 usage，并把末尾成员作为候选名，减少重复噪音。
- fenced code 内的 `#` 文本不会被误识别为 Markdown heading；usage 不绑定 owner symbol，因此不会把文档章节注入调用图 caller 链路。
- 新增 Markdown adapter 单测和端到端索引/搜索工作流测试，覆盖 section definition 检索与 fenced code reference 解析。
- README、Windows README、release checklist 与发布契约测试更新到 v4.7.5。

## [4.7.4] - 2026-06-24

### JavaScript/TypeScript exported value type propagation

- JS/TS adapter 对 `export const value = new Type()` 记录内部导出值类型候选；其他文件 `import { value }` 后，`value.method()` 可解析到 `Type.method`。
- SQLite 符号解析在 import alias 第一阶段之后消费这些内部候选，把导出实例名映射回真实类型；同模块存在多个同名方法时，JavaScript 类型限定命中优先于同模块裸方法回退，避免误连到文件内更靠前的同名方法。
- 该增强限定在 JavaScript import alias：内部候选只由 JS/TS AST adapter 产生，resolver 只对 `language === "javascript"` 的导入补充类型映射，Java、Python、.NET、Markdown 的既有查询路径不变。
- 新增工作流回归测试：覆盖 exported instance 跨文件调用链，并保留 Python variable type inference guard，防止非 JS 语言调用链解析回退。
- README、Windows README、release checklist 与发布契约测试更新到 v4.7.4。

## [4.7.3] - 2026-06-24

### Index queue coalescing visibility

- 同项目索引运行期间的重复 `indexProject` 请求继续复用 in-flight Promise，并在 `getInFlightIndexInfo()` 中记录 `dedupedRequests`，让 `/health` 能暴露重复请求压力。
- in-flight 状态新增 `status: "running"` 与 `queuedRequests` 字段，健康检查可直接展示索引队列/去重状态，而不需要读深度 SQLite 统计。
- 修复 in-flight 复用 timeout 与队列清理派生 Promise 的资源/错误处理：timeout 完成后会清理 timer，失败索引不会通过 cleanup `finally` 产生额外 unhandled rejection。
- 新增 `IndexCoordinator` 重复请求回归测试和 Web health shape 断言。
- README、Windows README、release checklist 与发布契约测试更新到 v4.7.3。

## [4.7.2] - 2026-06-24

### Health responsiveness under background indexing

- `/health` 改为轻量健康检查，不再遍历项目并逐个调用 `getProjectStats` 做同步 SQLite 统计，避免后台索引、写锁或大库统计期间健康检查被拖慢到超时。
- 健康检查仍返回 runtime、watch 状态、项目数量、in-flight indexing、向量配置，并从 `listProjects()` 的轻量字段推导 `latestIndexAt`；深度 file/chunk/symbol 统计继续留在项目详情接口。
- 新增 Web 回归测试模拟慢速 per-project SQLite stats，验证 `/health` 不等待该路径；focused 测试从 252ms 降到约 8ms。
- README、Windows README、release checklist 与发布契约测试更新到 v4.7.2。

## [4.7.1] - 2026-06-24

### Benchmark tooling + SQLite lock stabilization

- 新增 `scripts/benchmark-search.mjs`、`npm run benchmark:search` 与 `npm run release:benchmark`：支持 `--project`、`--query`、`--iterations`、`--concurrency`、`--timeout-ms`、`--json` 和 `--smoke`，输出 search p95、health p95 与事件循环响应性。
- `release:check` 纳入 benchmark smoke；smoke 会启动隔离 HOME 的临时 Web 服务、索引小项目并跑一次 search/health 并发探针。当前 release check 结果：resultCount 1、search p95 78ms、health p95 12ms、event-loop responsive 1/1。
- SQLite store 构造阶段统一应用 WAL、`busy_timeout=30000`、`synchronous=NORMAL`、`cache_size`、`mmap_size` 等连接级 PRAGMA，确保搜索 worker 的独立 SQLite 连接也具备同样的锁等待策略。
- benchmark smoke 失败时会输出子进程 stdout/stderr 和 `.ace-mcp/log`；一次性 smoke 服务默认关闭 auto-watch，避免临时环境文件监听触发 `EMFILE` 干扰发布验证。
- README、Windows README、release checklist 与发布契约测试更新到 v4.7.1。

## [4.7.0] - 2026-06-24

### SQLite 搜索 worker — 避免 better-sqlite3 阻塞主事件循环

- 新增 `SQLiteSearchWorkerClient` 与 `sqliteSearchWorker`：普通/结构化搜索中的 lexical、semantic FTS、unicode substring、symbol、path 和文件预览读取改为通过独立 SQLite 搜索 worker 执行，主 Web/MCP 事件循环只等待异步消息，不再被这些 `better-sqlite3` 同步读查询占住。
- dist 运行时使用 `worker_thread` 打开独立 SQLite 连接；源码/dev/test 运行时使用 `node --import tsx` IPC 子进程执行同一 worker 入口，规避 Node 原生 TS strip 对参数属性等语法的限制。
- `SearchService` 的 identifier boost 与结构化查询 fallback 同步切到 worker 读路径；向量搜索仍保留主进程内存/HNSW 缓存路径，避免跨线程复制大向量。
- 新增 `searchServiceConcurrency.test.ts`，先复现搜索 Promise 在 `setTimeout(0)` 前完成的问题，再验证 worker 化后 SQLite 搜索 pending 时事件循环可继续调度。
- 版本号、README、Windows README、release checklist 与发布契约测试更新到 v4.7.0。

## [4.6.9] - 2026-06-23

### 安装自检 + 发布 smoke test

- 新增 `ace-mcp --doctor`，检查 Node/npm、`better-sqlite3` 原生绑定、SQLite FTS5、数据/日志/配置目录写权限、Web 端口占用，以及 LLM/Embedding 配置；输出 `OK/WARN/ERROR` 与 `Next steps`，有错误时退出码为 1。
- 新增 `npm run release:smoke`（`scripts/smoke-release.mjs`）：从当前 `ace-mcp-4.6.9.tgz` 安装到临时全局 prefix，验证 `ace-mcp --version`、`ace-mcp --doctor`、`ace-mcp-web <随机端口>` 和 `/health`，并要求 Windows zip 已生成。
- `release:check` 纳入 `release:smoke`，发版链路变为 `npm test && npm run build && npm run release:pack && npm run release:win && npm run release:smoke`。
- Windows zip 安装脚本在 `npm install --omit=dev` 后自动运行 `node dist\index.js --doctor`，安装阶段即可暴露原生依赖、FTS5、目录权限和端口问题。
- README、Windows README 与 release checklist 更新到 v4.6.9，并补充安装失败、Web 打不开、`better-sqlite3` 编译失败和 MCP 命令路径问题的 doctor 排障入口。

## [4.6.8] - 2026-06-23

### Windows zip 安装包 + 发布清单

- 新增 `npm run release:win`，执行 `npm run build && node scripts/package-windows.mjs`，生成 `release/ace-mcp-v4.6.8-win-x64.zip`，zip 内包含 `dist/`、`package-lock.json`、README/CHANGELOG/LICENSE、Windows 启动脚本和安装入口。
- 新增 `scripts/install-windows.cmd` 与 `scripts/install-windows.ps1`，用于 zip 解压后的 Windows 本地安装；脚本检查 Node/npm，执行 `npm install --omit=dev`，并对 `better-sqlite3` 原生依赖失败给出 Node LTS 与 Visual Studio Build Tools 提示。
- 新增 `scripts/README-WINDOWS.md`，覆盖 zip 安装、npm/tgz 全局安装、`start-web.cmd`/PowerShell 启动、MCP 客户端 `ace-mcp.cmd` 路径、`ExecutionPolicy` 与常见问题。
- 新增 `docs/release-checklist.md` 与 `release:check` 脚本，固化 `npm test`、`npm run build`、`release:pack`、`release:win`、包内容检查、git tag/push 的发版步骤；`release:pack` 使用仓库内 `.npm-cache/`，避免全局 npm cache 权限问题影响打包。
- `packageManifest.test.ts` 扩展到 Windows zip 打包器、安装脚本、Windows README 和 release checklist，作为发布契约测试。

## [4.6.7] - 2026-06-23

### npm/tgz 全局安装 + Windows 启动脚本

- 包发布配置调整：`package.json` 改为可发布包，新增全局命令 `ace-mcp-web`，保留 `ace-mcp` 主命令；`files` 纳入 `scripts/`，继续排除 `dist/**/*.test.*` 与 `dist/test/**`，避免测试产物进入安装包。
- 新增启动脚本：`scripts/start-web.mjs` 作为跨平台 bin，默认以 `--web-port 8787` 启动，也支持 `ace-mcp-web 9000` 或 `ACE_MCP_WEB_PORT=9000 ace-mcp-web`；Windows 额外提供 `scripts/start-web.cmd` 与 `scripts/start-web.ps1`。
- 新增 `npm run release:pack`，执行 `npm run build && npm pack`，用于生成可全局安装的 `ace-mcp-4.6.7.tgz`。
- README 补充 npm 全局安装、tgz 全局安装、Windows PowerShell/cmd 启动脚本、Windows MCP 客户端命令路径示例，以及 Windows 上 Node LTS 与 `better-sqlite3` 原生依赖注意事项。
- 新增 `packageManifest.test.ts` 覆盖发布包清单、全局 bin、release 打包脚本和 Windows 启动脚本。

## [4.6.6] - 2026-06-22

### 补齐质量防线

- 恢复 `npm test` 的真实可执行性：补齐脚本中引用但仓库缺失的 17 个测试文件，覆盖 CLI、查询分析、端到端索引/搜索、Web `/health` 与参数校验、SQLite/VectorCache、搜索打分/辅助函数、语义文本、远程 Embedding fallback、QA 缓存、共享 schema、源码解码、IndexCoordinator freshness 与 evalRunner。当前仓库测试为 50 个用例。
- 测试暴露并修复中文复杂问题 source 估算缺陷：中文无空格问题此前会先命中 `wordCount <= 3` 的简单查询分支，即使包含「流程/逻辑/实现/整体」也只给 5 个 sources；现复杂/Review 意图优先，复杂问题按 15~20 个 sources 估算。
- 测试暴露并修复 GBK 中文源码解码评分缺陷：旧评分只看可打印字符数，GBK 中文可能被 latin1 乱码误判；现对可读 CJK 字符加权，优先选择可读中文解码结果。
- 验证：`npm test`、`npm run build`。

## [4.6.5] - 2026-06-15

### 修复暖机窗口内索引元数据失真

- v4.6.4 的 `--warm` 暖机用一个**合成 `IndexProjectResult`** 恢复各项目的 freshness 状态，其中硬编码了 `vectorIndex: { enabled: false }`、全零 `timings` 与零文件计数。在默认 `indexFreshness: "stale"`（30s）下——`"manual"` 策略下则无限期——`ensureFreshIndex` 会原样返回该缓存结果，导致暖机窗口内每个工具/Web 响应都把**向量索引误报为禁用**（即便项目已建好向量索引），`timings`/文件计数同样归零。
- 修复：暖机恢复改为铺展真实的 `projectStats.latestIndexEvent`（持久化的 `IndexEventSummary`，含真实 `vectorIndex`/`timings`/计数），其上仅铺 `project`/`projectId`/`projectRootPath` 三个身份字段；仅当 `latestIndexEvent` 为 `null` 时才回退到旧的硬编码默认值。
- 不改动「暖机期间视为刚索引」的跳描行为（与 `stale` 契约一致且受 `indexFreshnessSeconds` 限界），仅修正上报的元数据。
- 新增本地回归测试（`indexCoordinator.test.ts`）：`"manual"` 策略下恢复带 `enabled:true` 的事件后 `ensureFreshIndex` 透传 `vectorIndex.enabled=true`，`null` 事件回退仍为 `false`；测试 124→126 全绿。

## [4.6.4] - 2026-06-15

### 冷启动暖机——消除重启后首次查询延迟

- 新增 `--warm` CLI 标志：服务启动后异步暖机已索引项目，首次查询不再触发全量增量扫描（此前冷启动首次查询 18-22s → 暖机后 <2s）
- 三层暖机策略：
  1. 从数据库恢复 `lastIndexedAtMs` / `lastIndexResult` 内存状态，使 `ensureFreshIndex("stale")` 跳过已知最新项目
  2. 预加载向量缓存 + 触发异步 HNSW 索引构建（含磁盘缓存加载），首次向量搜索不再阻塞加载
  3. 预构建语义 FTS 索引（如缺失），确保首次语义搜索无需等待
- 暖机完全异步、不阻塞 MCP/Web 可用性；尊重 `vectorCacheMaxProjects` 限制，仅预加载最近索引项目的向量
- 新增 `IndexCoordinator.restoreFreshnessState()` 方法 + `SQLiteStore.listProjectsWithIds()` 方法
- 暖机为可选功能，默认关闭；通过 `--warm` 启用

## [4.6.3] - 2026-06-15

### 修复 PNG 导出失败

- v4.6.2 的 PNG 导出在浏览器里失败：mermaid v10 的 flowchart 默认 `htmlLabels: true`，节点文字用 `<foreignObject>` 包 HTML 渲染；Chrome 把含 `foreignObject` 的 SVG 光栅化到 canvas 时会污染 canvas，`toBlob`/`toDataURL` 抛 SecurityError（SVG 导出不经 canvas 故正常）。
- 修复：`mermaid.initialize` 增加 `flowchart: { htmlLabels: false }`，标签改用纯 `<text>` 渲染，SVG 可无污染光栅化为 PNG；流程图与调用链图外观无退化（单行中文标签）。
- 同时 PNG 导出改用 data URL（`encodeURIComponent` 处理 UTF-8/中文）加载 `Image`，比 blob URL 跨浏览器更可靠。
- 用真实 Chrome（CDP）验证：渲染后 `foreignObject` 数为 0、`toDataURL("image/png")` 成功产出 33KB 有效 PNG、canvas 未污染、中文流程图显示正常。

## [4.6.2] - 2026-06-12

### 流程图导出（PNG / SVG / 复制 Mermaid 源码）

- v4.6.1 的业务流程图与 v4.3.5 的调用链图都只能看不能带走，业务方贴文档/聊天只能截图。本版给两类 Mermaid 图都加导出工具栏（渲染成功后注入，无 SVG 时不注入）：
  - **下载 PNG**：渲染后的 SVG 经 `serializeSvg`（补 `xmlns` + 从 `viewBox` 写明像素宽高）→ blob URL → `Image` → `canvas`（×2 清晰度、白底）→ `toBlob` 导出，失败提示改用 SVG
  - **下载 SVG**：序列化为独立 `image/svg+xml` 文件，矢量无损
  - **复制 Mermaid 源码**：原始源码写入剪贴板（`navigator.clipboard` 优先、非安全上下文回退 `execCommand`），按钮短暂显示「已复制 ✓」
- 文件名经 `sanitizeFileName` 清洗非法字符（中文保留）；调用链图容器跨问答复用，重渲染时旧工具栏被替换避免源码闭包过期/重复注入
- 纯前端增量，不动后端/索引/打分；后端测试 123 用例回归无变化

## [4.6.1] - 2026-06-12

### QA 答案附业务流程图 + 自动化质量防线（`--eval` golden 用例）

- **业务流程图（业务需求）**：智能问答分析完业务逻辑后，在答案末尾自动追加一节「业务流程图」（`flowchart TD`），把关键步骤/判断节点可视化，对业务方更直观。改动点：① `QA_SYSTEM_PROMPT` 新增规则——问题涉及流程/逻辑/场景/步骤时输出**一个** ```` ```mermaid ```` 块、节点用双引号包裹的中文标签、禁用 `<br/>` 与图内 `[N]` 引用、简单查找类问题不画图（一处提示词覆盖 MCP `ask_codebase`、Web POST、SSE 三条路径）；② 前端 `renderMarkdown` 先抽取 ```` ```mermaid ```` 块为占位符再走其余 markdown/引用变换、最后还原为 `<div class="qa-flow-diagram"><pre class="mermaid">`，避免图源被引用正则与段落变换破坏；③ 流式结束（`done`）后调用 `mermaid.run()` 渲染为 SVG，失败时 try/catch 回退保留原文代码块。MCP 路径答案含 mermaid 文本块，由宿主自行渲染
- **自动化质量防线（`--eval`）**：新增 `--eval <caseFile>` CLI 入口，加载 JSON golden 用例文件、对每个 suite `ensureFreshIndex` 后跑 `evaluateSearchQuality`，打印逐用例 PASS/FAIL（含 rank、缺失文件、原因）+ 汇总指标（passRate/top1/top5/MRR），按 `minPassRate`（默认 1.0）判定整体并以退出码 0/1 返回，可纳入发版前回归。新增 `npm run eval` 脚本、`src/core/search/evalRunner.ts`、`example/eval-cases.example.json`（脱敏示例，对 ace-mcp 自身可直接跑通）。真实业务 golden 用例置于 `eval-cases/`（已 gitignore，不入仓库）
- 测试 117→123（新增 `--eval` 解析与 evalRunner 配置/汇总用例）

## [4.6.0] - 2026-06-11

### P3 稳健性打包：SSE 断连中止（#39）+ cosine 合一（#34）+ 缓存淘汰 FIFO（#35）+ Error/AppError 统一（#38）

- **SSE 断连中止上游 LLM（#39）**：此前客户端断连后 handler 仅跳出流式循环，`streamComplete` 内部的 fetch 未被 abort——上游 LLM 继续生成直到完毕（浪费 token + 占连接）。现新建 `AbortController`，在 `res.on("close")` 中 abort 并通过既有 `options.signal` 接入 `streamComplete`；LLM 阶段前增加断连早退。（超时机制与断连检测此前已存在，本次补的是「断连即中止上游」这一缺口）
- **cosineSimilarity 合一（#34）**：`vectorCacheStore.ts` 的私有实现删除，统一引用 `embedding.ts` 导出版（两处函数体逐行相同，零行为变更；实际重复为 2 处而非 ROADMAP 所记 3 处）
- **缓存淘汰 FIFO 化（#35）**：`remoteEmbedding.evictQueryCache` 与 `searchService.evictSearchCache` 的超量裁剪此前全量收集 + O(n log n) 排序。两者条目均只在 miss 时插入、命中不重写，Map 插入序即时间序——前者改为头部 TTL 扫描（首个未过期即停）+ FIFO 裁剪；后者改为跨项目 k 路头比较取全局最旧。qaCache/queryExpander 本就是 FIFO，未动
- **Error/AppError 统一（#38）**：`llmClient`（未配置 400 `LLM_NOT_CONFIGURED`、API 非 2xx 502 `LLM_API_ERROR`、空响应 502 `LLM_EMPTY_RESPONSE`、超时 504 `TIMEOUT`）与 `summaryGenerator`（未配置 400、未索引 404 `PROJECT_NOT_INDEXED`）的裸 `Error` 改为 `AppError`，Web 出口不再一律落 500/INTERNAL_ERROR；`fallbackOnTimeout` 路径与错误文案不变。CLI/autostart/HNSW 二进制格式等进程级/内部错误维持原状
- **引用跳转容错修复**：LLM 偶发输出带行号的引用（如 `[1:L60-L88]`），前端正则只认纯 `[N]`，导致显示为死文本无法跳转源码卡片。前端正则改为容错 `[N(:Lx(-Ly))]` 形式（保留原文显示、按 N 跳转），同时提示词明确要求只用纯 `[N]`、行号写在括号外
- 测试 108→117（remoteEmbedding 用例纳入 test 脚本 + 新增 FIFO 淘汰用例）

## [4.5.15] - 2026-06-11

### 打分恰好一次（#23）+ CJK 语义 FTS 词数上限（#37）

- **打分恰好一次（#23，行为修复）**：`scoreMergedResult` 从 `result.score` 起算并叠加 bonus，但此前在排序管线被多次调用且把结果**写回 score**——`choosePreferredResult` ×1、`dedupeSameFileResults` per-file 排序 ×2、`rerankResults` ×3。即有碰撞的结果 bonus 累加 3 次、无碰撞 2 次，**加成倍数因代码路径而异，排序被路径依赖地扭曲**。现 `choosePreferredResult` 改为仅比较不写回、`rerankResults` 删除二次打分，`dedupeSameFileResults` 的 per-file 排序成为唯一打分点。实测中文/混合查询的业务逻辑类（Logic/Processor）排位上升、枚举/常量类下降；纯标识符查询不变。
- **CJK 语义 FTS 词数上限（#37）**：`buildSemanticFtsQuery` 此前硬截 8 个词，v4.5.13 的 CJK bigram 分词后中文问题轻松产出 13+ bigram 被截掉。现改为 CJK 感知：含 CJK 词上限 15，纯 ASCII 维持 8（行为不变）。实测中文查询 semantic 候选 15→18，热态耗时仍 ~1.4s。
- 测试 103→108：新增打分幂等回归用例与 `semanticText.test.ts`（CJK/ASCII 上限、空词）。

## [4.5.14] - 2026-06-10

### ask_codebase reranker 对齐 — 去掉硬编码强制开启

- **背景（#42 重测结论）**：v4.5.13 修掉 `ensureSemanticIndex` O(n²) 后重测 QA 分解：`queryExpansionMs 291 / searchMs 376 / rerankerMs 0(Web) / llmMs 116752`。此前「queryExpansion 8s 超时失效、实测 55s」属**误判**——旧测量中 expansion 与 search 共用 Promise.all 计时，真正慢的是已修复的搜索；abort 超时机制本来正常。剩余 ~97% 耗时是最终回答 LLM 端点的生成速度本身（慢端点 × 长输出 × 大上下文），属配置/选型问题：可换更快模型或调低 `llmMaxTokens`/`maxSources`。
- **修复**：MCP `ask_codebase` 此前硬编码 `enableReranker: true`，强制覆盖全局默认 `enableLlmReranker=false`，MCP 问答路径每次多付 ~10s reranker LLM 调用（Web POST/SSE 与 `search_context` 均尊重配置）。现去掉硬编码，回落配置默认；同时 schema 新增可选 `enableReranker` 参数，可按请求显式强开/强关（`参数 ?? 配置` 语义，与 QA 管线既有行为一致）。

## [4.5.13] - 2026-06-09

### 中文查询分词 + 语义索引存在性检查性能修复

- **中文查询分词**：自然语言中文问题（如「假确认场景的退规有什么特殊的吗」）在 `analyzeQuery` 被切成**一个 14 字整串 token**——因 CJK 属 `\p{L}`、中文无空格、`TOKEN_SPLIT_PATTERN` 在其间无断点。`queryAnalyzer` 新增 `segmentCjkTokens`，复用既有 `buildCjkBigrams`（semanticText.ts）把 CJK 连续串切成 bigram：**整串仍保留**（对「极速改签预订」等复合业务词保精确匹配）并追加 bigram（`MAX_CJK_TERMS=16` 上界）。`tokens`/`ftsQuery` 改用切分结果，`semanticTerms`/`naturalLanguage`/单字 CJK 行为不变。
- **语义索引存在性检查性能修复（关键）**：`ensureSemanticIndex`（每次语义搜索都会调用）此前用 `LEFT JOIN chunk_semantic_fts ON chunk_id ... WHERE IS NULL` 判断「哪些 chunk 缺语义文本」。因 FTS5 的 `chunk_id` 是 `UNINDEXED`，该 JOIN 退化为**逐 chunk 全表扫 FTS**（O(n²)），在 2k chunk 的项目上实测 **~122s**，且每次查询都白跑一遍（结果恒为 0 缺失）。改为 `chunk_id NOT IN (SELECT chunk_id FROM chunk_semantic_fts)`（对 FTS 仅一次 O(n) 扫描）：实测 **122s → 1.2s**。**这才是中文问答慢的真正根因**——实测同一查询端到端 **~64s → ~1.8s**。

## [4.5.12] - 2026-06-09

### 放开参考代码量 — 提高默认上下文预算 + 按请求覆盖

- **背景**：对实现较大的接口提问时，参考代码不够用。根因是上下文 token 预算 `qaMaxContextTokens` 默认仅 24000，超出后 `compressContext` 会把每个来源片段按 `预算/来源数` 截断，大方法实现被切掉。
- **提高默认**：`qaMaxContextTokens` 24000 → **48000**，`qaMaxSourcesDefault` 10 → **15**，让默认问答就带更多完整代码。
- **按请求覆盖**：`ask_codebase` 与 Web `/api/qa/ask`（含 SSE）新增可选 `maxContextTokens` 参数，按需调大单次问答的上下文预算；新增上限配置 `qaMaxContextTokensMax`（默认 200000，env `ACE_MCP_QA_MAX_CONTEXT_TOKENS_MAX`）做钳制，避免超出 LLM 上下文窗口。三处预算消费点（`runQaPipeline` 的 assemble/compress、SSE 流式路径）统一用钳制后的预算。
- **注意**：最终可用量仍受所配置 LLM 的上下文窗口约束；若模型窗口较小，请相应下调 `ACE_MCP_QA_MAX_CONTEXT_TOKENS`。

## [4.5.11] - 2026-06-09

### QA 上游使用方（caller）扩展 — 让业务逻辑类进入问答上下文

- **背景**：智能问答对「X 场景有什么特殊处理」这类问题答非所问。实测「假确认场景的退规有什么特殊的吗」时，召回的全是 model/enum/VO 定义类，而真正回答问题的业务逻辑 `ConfirmTraceEndorseProcessor`（它**调用** `TicketEndorseVO.isFakeConfirm()` 做特殊分支）从未被召回。
- **根因**：QA 管线的结果扩展只往「下游被调实现」方向走（v4.4.8 `findDownstreamImplementations` 用 `findCallees`）。而这类问题的答案恰是「**谁在使用该符号做业务判断**」=top 结果符号的 **caller**。通用打分只看 token/路径/符号匹配，定义符号的 model 类（字段+getter+setter 多次命中）必然压过只调用一次的业务类，使用方进不了候选集。
- **修复**：对称补齐 v4.4.8——新增 `findUpstreamUsages`（`callChainExtractor.ts`）。自然语言问答的召回结果多为 chunk 级、无显式 `symbol`，故从结果窗口（top 10）的**代码片段中提取已定义符号**（getter/方法名），对每个符号查 `findCallers`，把使用方源码（含调用点 ±15 行）拉进问答 context；对**业务层 caller**（service/logic/processor/handler/impl 等路径或符号）加权 1.5×、限量去噪后并入。QA 管线在 downstream 扩展之后接入。**纯本地调用图查询，不增加 LLM 调用、不改通用打分**。实测「假确认场景的退规」从只召回 model/enum 变为成功召回 `ConfirmTraceEndorseProcessor` 等业务处理类。

## [4.5.10] - 2026-06-09

### searchByPath 文件名匹配度排序（#24）+ 日志统一（#31）

- **searchByPath 文件名匹配度排序**：`searchByPath` 此前仅按路径长度排序 + LIMIT，导致路径较长但文件名精确匹配的文件可能被提前截断。现改为多取候选（`Math.max(limit*5, 50)`）后在 JS 中按 basename 匹配度重排（去扩展名精确 > basename 精确 > 前缀 > 包含 > 仅目录命中，同档按路径长度），再截断到 `limit`。评分逻辑（`scoreMergedResult`）不变，仅改善路径搜索的候选排序与存活。
- **日志统一**：`RemoteEmbeddingProvider` 的两处 `console.warn` 改为注入的 `logger?.warn`（`createEmbeddingProvider` 新增可选 `logger` 形参，由 `index.ts` 传入）。此前直接 `console.warn` 与全项目日志不一致，且在 MCP stdio 传输下向 stdout 打印有破坏协议风险。

## [4.5.9] - 2026-06-09

### Web API 验证统一（#29）+ 关键路径测试覆盖（#32）

- **Web API 验证统一**：新增 `src/core/validation/schemas.ts` 作为入参枚举/边界/默认值的**单一来源**（导出 `SEARCH_FILTER_LANGUAGES`/`SEARCH_MODES`/`SEARCH_RESULT_MODES`/`QA_CONTEXT_MODES`/`INDEX_MODES` 与 `TOPK_*` 等，及严格 zod schema 工厂）。MCP 工具（`search_context`/`find_definition`/`find_references`/`find_callers`/`find_callees`/`get_file_snippet`/`index_project`/`ask_codebase`）改为引用共享 schema，删除各文件重复的枚举常量，行为不变。新增 `src/web/requestValidation.ts` 宽松解析层：Web 路由复用同一套枚举/边界，沿用 coerce+clamp，仅当必填项（`query`/`projectRootPath`/`question`/`filePath`）缺失时返回 `400 VALIDATION_ERROR`，前端零改动。顺带修正 `qa/ask` POST 的 `contextMode` 默认值（`chunk`→`merged-file`，与 SSE/MCP 对齐）。
- **关键路径测试覆盖**：测试从 33 个增至 **97 个**。新增 9 个测试文件覆盖：`safeJsonParse`（#30 防护）与 `sqliteStoreHelpers`、`searchScoring`/`searchHelpers` 纯函数、`QaCache`、共享严格 schema（越界/未知枚举 reject）与 Web 宽松解析器（clamp/默认/400）、`VectorCacheStore` 增量 reconcile（临时 SQLite 夹具）、`sqliteStore.deleteFiles` 级联与覆盖率计数、`indexCoordinator` 的源码解码助手（UTF-8/GBK/二进制）。`decodeSourceBuffer`/`isValidUtf8`/`scoreDecodedContent` 导出以便单测（零行为变更）。

## [4.5.8] - 2026-06-08

### JSON.parse 防护（#30）+ 大文件拆分（#18）

- **JSON.parse 防护**：新增 `safeJsonParse<T>(raw, fallback, logger?, context?)` 工具，套用到 `sqliteStore` 读取数据库列后直接 `JSON.parse` 的 6 处（`project.languages` ×3、`index_event.metadata_json`、`symbol_usage.candidate_names`、`chunk.symbol_names`）。此前列内容损坏会同步抛错崩溃整个进程，其中 `candidate_names`/`symbol_names` 两处在事务循环内（一条坏行回滚整个事务）；现在损坏数据降级为空值并记 warn 日志。
- **大文件中等拆分**：在公共 API 与全部现有测试保持不变的前提下，把三个巨型文件拆成聚焦模块：
  - `sqliteStore.ts` 2879 → 2004 行：向量缓存 + HNSW 簇抽成独立 `VectorCacheStore` 类（`src/core/storage/vectorCacheStore.ts`，`SQLiteStore` 委托），row 类型 → `sqliteStoreTypes.ts`，纯函数 → `sqliteStoreHelpers.ts`。
  - `app.ts` 1532 → 50 行：30 条 Express 路由按域拆成 `src/web/routes/{meta,index,admin,search,summary,qa}Routes.ts`（各导出 `registerXRoutes(app, deps)`），类型 → `src/web/types.ts`，纯 helper → `src/web/routeHelpers.ts`。
  - `searchService.ts` 1765 → 1073 行：模块级纯函数拆到 `searchScoring.ts`（打分/去重/合并/重排）与 `searchHelpers.ts`（工具/归一化/片段展开），类体不变。
- 纯结构性重构，无行为变更；33 个现有测试不改动且全部通过。

## [4.5.7] - 2026-06-08

### 增量索引 vector 缓存精准失效

- **问题**：此前增量索引（含 watcher 自动触发）只要有任意文件变更，就会**整体清空**该项目的内存 vector 缓存——三处无脑 `clearVectorCache(projectId)`（`recordIndexEvent`、`deleteFiles`、`writeChunkVectors`）+ `index_version` 自增导致缓存键失配。结果：改 5 个文件也会让下一次向量搜索从 SQLite 全量 `SELECT` 10 万条向量并从零重建整个 HNSW 索引。
- **精准失效**：新增 `reconcileVectorCacheAfterIndex`，增量索引末尾只移除受影响文件的旧向量、重查这些文件的当前向量、并**同步缓存的 `index_version`**，使 `getProjectVectors` 在版本自增后仍命中缓存，彻底避免全量重载。`deleteFiles` 改用 `removeVectorCacheByPaths`（仅删受影响文件向量），`writeChunkVectors` 改用 `upsertVectorCacheByChunkIds`（仅更新已写入 chunk），`recordIndexEvent` 不再触碰缓存。
- **HNSW 处理**：因 HNSW 无法安全增量改图（`add` 不重连、`deserialize` 钉死 `maxElements`、`remove` 近似），受影响时标记索引 stale，下次向量搜索按需异步重建；重建期间基于已修补的 `vectors[]` 走暴力搜索返回正确结果，无"服务脏 HNSW"窗口。
- **兜底**：受影响文件数超过 400（全量重索引/大批变更）时回退为整体清空，同时规避 SQL `IN` 的 999 变量上限。`writeChunkVectors` 在缺省 `projectId` 时保留旧的整体清空行为。
- 纯运行期缓存一致性改动，无需重建磁盘索引。

## [4.5.6] - 2026-06-05

### HNSW 构建分批 yield + CJK 单字 token 搜索 + symbol full_name 函数索引

- **HNSW 构建分批 yield**：`HnswIndex` 新增 `addBatchAsync(items, yieldEvery=500)`，构建时每 500 个节点 `await setImmediate` 让出事件循环；`buildHnswIndexAsync` 的 `setImmediate` 回调改为 async 并 await 之。此前 `addBatch` 是同步紧循环，整个 HNSW 构建在一个 tick 内跑完，大型项目冷启动阻塞数十秒、卡住所有并发请求。
- **CJK 单字 token 搜索**：修复 `analyzeQuery` 的 `isSymbolLike` 判定——纯 CJK 单 token（如"票""出票"）此前因 `SYMBOL_TOKEN_PATTERN` 的 `\p{L}` 匹配被判为 symbol-like，导致 auto 模式关闭 semantic-fts 阶段，而 semantic FTS 正是靠 bigram 前缀匹配中文的唯一途径。新增 `!NON_ASCII_PATTERN.test(token)` 约束后，纯中文查询能正常走 semantic 召回。纯查询侧改动，无需重建索引。
- **symbol full_name 函数索引**：新增 `idx_symbol_full_name_lower ON symbol(LOWER(full_name))`，加速符号解析（findResolvedReferences）和 searchBySymbols 中的 `LOWER(s.full_name) = ?` 等值匹配。

## [4.5.5] - 2026-06-04

### 多源分数归一化 + Java Lambda/方法引用解析 + HNSW 二进制序列化

- **多源分数归一化**：`mergeResults` 合并前对每个搜索源的分数做 min-max 归一化至 [0,1]。此前各源分数量级差异大（lexical ~0-1, symbol ~0-0.8, path ~0-0.65, semantic ~0.35-1），直接求和导致高量级源垄断排序；归一化后每个源等权贡献，跨源命中结果排名更合理。
- **Java Lambda/方法引用解析**：Java 适配器新增 `METHOD_REF_PATTERN`（`Foo::bar`、`this::process`、`var::method`）和 `LAMBDA_PATTERN`（`x -> foo(x)`）的调用关系提取。方法引用解析接收者类型（通过 variableTypes/importMap），生成与普通方法调用一致的 candidateNames；Lambda 体中的方法调用额外补录。此前 `stream().map(Foo::getBar)` 等函数式调用无法被调用链追踪。
- **HNSW 二进制序列化**：`HnswIndex.serialize()` 从 JSON 替换为紧凑二进制格式（magic + version + config header + per-node 变长 ID + Float32 向量）。1536 维向量 JSON 约 30KB/node，二进制仅 6KB/node，总体缩小约 5 倍。`deserialize()` 自动检测 magic 字节区分新旧格式，向后兼容旧 JSON 缓存文件。

## [4.5.4] - 2026-06-04

### vectorCache 内存控制 + FTS 批量删除 + 文件片段缓存 + callChain 并行 + 符号解析消歧

- **vectorCache 内存控制**：HNSW 构建或从磁盘加载后释放 vectors 数组（节省约 600MB/10 项目），暴力搜索时从 SQLite 懒加载（`reloadVectorsFromDb`）。
- **FTS 删除批量化**：`deleteFiles` 中逐条 `DELETE FROM chunk_fts WHERE chunk_id = ?` 改为先收集所有 chunk_id 再 `WHERE chunk_id IN (...)` 批量删除，减少 SQL 语句数量。
- **readFileSnippet LRU 缓存**：新增 `fileSnippetCache`（200 条上限，mtime 失效），避免重复全量读取文件再切片。同一文件多次 snippet 请求直接从缓存行切片。
- **callChain 同层并行**：`extractCallChains` 中 callers/callees 的 `extractCallEntriesWithDepth` 调用从串行 `await` 改为 `Promise.all` 并行。
- **符号解析消歧**：`resolveRows` 排序新增同文件/同模块优先排序键。同名方法（如多个类的 `process`）在评分相同时优先选择与调用方同一文件的符号，减少调用链误解析。

## [4.5.3] - 2026-06-04

### HNSW heap 优化 + CTE 查询 + QA 上下文扩展 + 过滤修复 + catch 日志 + 组合索引

- **HNSW searchLayer heap 替代 Array.sort**：实现 `MinHeap` 和 `MaxHeap` 替代 `searchLayer` 中的 `Array.sort()` 操作。此前每次 neighbor 扩展都做全量排序，复杂度 O(ef·n·log n)；现在 push/pop 操作 O(log n)，整体搜索性能显著提升。
- **N+1 关联子查询 → CTE**：`getFilePreviewResults` 和 `searchByPath` 中的 3 个关联子查询（获取 first chunk 的 start_line/end_line/content）替换为 CTE + LEFT JOIN。此前 N 个文件产生 3N 次子查询；现在 CTE 一次计算所有 first chunk，再 LEFT JOIN 关联，查询效率大幅提升。
- **QA call chain 上下文扩展**：call chain 节点上下文从 ±5 行扩展到 ±15 行（CONTEXT_PAD: 5→15）。此前 Java/C# 方法（通常 15-30 行）在 ±5 行窗口中方法体大概率截断；现在 30 行窗口覆盖大部分方法，QA 答案质量显著提升。
- **identifier boost 过滤修复**：identifier-priority boost 二次搜索传入的 filters 从 `{}` 改为 `normalizedFilters`。此前用户指定 `languages: ["java"]` 时 boost 搜索会跨所有语言执行，返回不相关结果污染分数。
- **空 catch 加日志**：qaPipeline.ts（6 处）、app.ts（6 处）、searchContext.ts（1 处）、indexCoordinator.ts（1 处 `.catch(() => {})`）中的空 catch 块改为 `catch (err)` 并加 `logger.debug/warn` 日志。此前生产环境空 catch 吞错误，难以诊断问题。
- **symbol_usage 组合索引**：新增 `idx_symbol_usage_owner_resolved ON symbol_usage(owner_symbol_id, resolved_symbol_id)` 和 `idx_symbol_usage_resolved_owner ON symbol_usage(resolved_symbol_id, owner_symbol_id)` 双列组合索引，加速 findCallGraph/findResolvedReferences 的核心查询。

## [4.5.2] - 2026-06-03

### QA 缓存一致性 + 索引健康监控

- **QA 缓存键加入内容 hash**：`QaCache.hashSource()` 新增可选参数 `contentSnippet`，将搜索结果 snippet 前 512 字符纳入 MD5 计算。此前缓存键仅基于 `filePath:startLine-endLine`，文件内容变更后 5 分钟内再问同样问题会命中旧缓存、返回过时答案。现在内容变更自动导致缓存键变化，旧缓存自然失效。
- **QA 缓存清除 API**：新增 `POST /api/qa/cache/clear` 路由，支持手动清除 QA 缓存。
- **cache_stats 加入 QA 缓存统计**：MCP `cache_stats` 工具返回新增 `qaCache` 字段（size、maxSize、ttlMs），与已有 searchCache 统计并列。
- **索引健康监控**：`/health` 端点新增 `indexing` 字段，暴露当前正在索引的项目列表和已耗时（elapsedMs）。`IndexCoordinator` 新增 `inFlightStartTimes` Map 记录索引开始时间，`getInFlightIndexInfo()` 方法实时计算 elapsedMs。此前排查索引卡死问题时无法看到哪些项目正在索引、已耗时多久。

## [4.5.1] - 2026-06-03

### 搜索召回优化 + 上下文装配修复

- **代码标识符优先搜索策略（P0）**：当查询同时包含代码标识符（camelCase/snake_case/PascalCase）和自然语言（中文/英文）时，新增标识符优先搜索轮次。纯标识符 FTS 搜索结果获得 0.5× 分数加成，使目标 Controller/Service 在混合查询中排名显著提升。此前中文词条匹配大量无关文件，稀释标识符精确匹配，导致目标文件被推至 #20。
- **上下文截断居中（P1）**：`compressContext` 截断逻辑从"从文件头开始截断"改为"以匹配行范围为中心截断"。此前 182 行 Controller 文件截断后只保留前 N 行（import/package 声明），目标方法在 line 100+ 完全不可见。现在截断窗口以匹配方法为中心，确保核心代码始终在上下文中。
- **移除冗余 snippet windowing**：v4.5.0 在 qaPipeline 层的 snippet windowing 代码已由 compressContext 层的居中截断完全覆盖，移除以消除重复逻辑。

## [4.5.0] - 2026-06-02

### QA 上下文完整性修复

- **下游搜索片段展开**：`findDownstreamImplementations` 调用 `searchService.search()` 时 `includeContextLines` 从 0 改为 15，使下游搜索结果片段从索引原始大小（~1-3 行）展开至匹配行 ±15 行上下文，方法体实现正式可读。此前 `expandResultSnippets` 因 `includeContextLines=0` 短路，返回索引中的微小片段，LLM 只能看到方法签名而无法描述业务逻辑。
- **调用链片段截断提升**：`extractCallEntriesWithDepth` 中 `snippet.slice(0, 200)` 改为 `slice(0, 600)`，调用链上下文纳入更多代码细节。
- **DTO 类型自动发现**：新增 `extractTypeReferencesFromSnippet` 函数，从源码片段提取 PascalCase 类型引用（DTO/VO/Param/Query 等），与已有的方法调用提取并行运行。解决了此前 ASK 管线只能发现方法调用下游、完全遗漏 DTO 模型文件的问题。

## [4.4.9] - 2026-06-02

### 下游搜索回退逻辑修复

- **源码级提取与调用图并行**：修复了 `findDownstreamImplementations` 中源码级方法调用提取被阻隔的严重 bug。此前 `findCallees` 对未完整索引的方法（symbolId=None）返回文本匹配假阳性结果，导致 `if (calleeNames.size === 0)` 守护条件永远不满足，源码级正则提取实际从未执行。现移除条件守护，调用图与源码提取始终并行运行、结果合并，确保 Controller 方法的核心 Service/工具类实现能被稳定发现。

## [4.4.8] - 2026-06-02

### QA 下游实现自动发现

- **调用图驱动的下游搜索**：ASK 管线搜索到方法定义后，自动通过索引调用图（`findCallees`）提取被调用方法名，执行补充搜索并将下游 Service/工具类实现注入 LLM 上下文。解决了此前只找到 Controller 方法定义、看不到核心业务实现（如 `OrderTgqServiceImpl.queryForShowBySerialNo`）的问题。
- **源码级方法调用提取**：新增 `extractMethodCallsFromSnippet` 函数，从源码片段中提取方法调用名（而非仅定义），作为调用图索引的补充回退。支持 Java/C#、JavaScript/TypeScript、Python 四种语言。
- **调用链提取器增强**：`findDownstreamImplementations` 优先使用索引调用图，无结果时回退到源码级正则提取（≥8 字符的方法名过滤，±15 行上下文窗口）。

## [4.4.7] - 2026-06-02

### FTS 中文噪声过滤

- **FTS 查询净化**：查询中包含代码标识符（camelCase/PascalCase 如 `matchForShow`）时，FTS 搜索自动排除 CJK 噪声词条（如"接口"、"逻辑"、"什么样"），解决中文自然语言查询中关键词稀释导致目标代码排名下降的问题。
- **覆盖率评分优化**：含代码标识符的非路径查询中，token 覆盖率计算排除 CJK token，确保标识符精确匹配获得应有的评分权重。路径查询（如 `src/退款.service.ts`）不受影响。
- **搜索预算大幅提升**：`DEFAULT_SEARCH_BUDGET` 从 30s 提至 600s（20x），各子阶段同比例放大，解决大型项目搜索超时问题。
- **FTS5 查询优化**：语义前缀词上限从 24 降为 8，减少前缀扫描开销；`searchByTextSubstrings` 移除 `instr()` 全表扫描后校验，仅用 FTS5 MATCH 过滤。

## [4.4.6] - 2026-06-01

### 搜索性能优化

- **QA 管线并行化**：查询扩展与 Round1 搜索并行执行（`Promise.all`），减少串行等待时间。Reranker 增加 10s 超时保护，防止 LLM 调用无限阻塞。查询扩展结果新增 LRU 缓存（100 条，5 分钟 TTL），相同问题不重复调用 LLM。
- **向量搜索冷启动优化**：HNSW 索引磁盘读写从同步改为异步（`fs.promises`），不阻塞主线程。首次加载立即返回空索引，后台异步构建 HNSW 索引。
- **调用链提取并行化**：多符号调用链查询从串行 `for...of` 改为 `Promise.all` 并行。递归深度展开同层条目也并行处理。
- **SQL 查询优化**：新增 `LOWER(name)` 表达式索引加速符号模糊搜索；文本子串搜索用 FTS5 `MATCH` 预过滤替代全表 `instr()` 扫描；3 处关联子查询改为 `LEFT JOIN`。

## [4.4.5] - 2026-05-29

### LLM 最大输出 token 可配置

- **"LLM 最大输出"输入框**：智能问答高级选项新增 `maxTokens` 配置（默认 8192，范围 512~32768），用户可自行调整 LLM 回答的最大 token 数。此前默认 2048，结合本地代码后回答经常被截断。
- **`llmMaxTokens` 默认值从 2048 提升到 8192**：确保回答不会被截断。

## [4.4.4] - 2026-05-29

### 问答本地代码开关

- **"结合本地代码"开关**：智能问答高级选项新增 checkbox，控制是否读取搜索命中文件的完整本地源码。开启时使用 `full-file` 模式（读取完整文件内容），LLM 能看到完整实现逻辑，回答更准确但消耗更多 token；关闭时使用 `chunk` 模式（只用索引中的代码片段），更快更省 token。默认开启。

## [4.4.3] - 2026-05-29

### 调用链源码补全

- **调用链代码片段自动补全**：QA 管线在提取调用链关系后，自动读取每个 caller/callee 的源码（上下文 ±5 行），作为独立 section 注入 LLM 上下文。此前调用链只返回符号名和位置（如 "`processRefund` at RefundService.java:42"），LLM 无法理解调用链上的具体实现逻辑。现在 LLM 可以同时看到搜索结果和调用链上下游的源码。
- **去重机制**：调用链源码与搜索结果按 `filePath:startLine` 去重，避免重复注入相同代码。
- **prompt 分区展示**：调用链源码以 `[call-chain-N]` 标记在独立 `## Call Chain Source Code` section 中展示，与搜索结果的 `[N]` 引用区分。

### 上下文容量提升

- **`qaMaxContextTokens` 从 12000 提升到 24000**：调用链源码补全会增加上下文量，token 预算翻倍确保搜索结果和调用链源码都能完整注入。
- **`qaMaxSourcesMax` 从 50 提升到 100**：支持更多参考代码片段，配合更大 token 预算使用。
- **前端参考代码数量上限同步**：前端 `max` 从 50 提升到 100。

## [4.4.2] - 2026-05-29

### HNSW 向量搜索

- **HNSW 近似最近邻索引**：新增 `hnswIndex.ts`，实现纯 JS 的 HNSW（Hierarchical Navigable Small World）算法。搜索复杂度从 O(n) 暴力余弦相似度降低到 O(log n)，大幅提升大型项目（10k+ chunks）的向量搜索性能。
- **自动索引构建与缓存**：首次加载向量时异步构建 HNSW 索引，序列化到磁盘 `~/.ace-mcp/data/hnsw/`，后续启动直接加载避免重建。
- **透明回退**：当查询带有过滤条件或候选集预过滤时，自动回退到暴力搜索保证正确性。

### 调用链深度增强

- **可配置调用链深度**：`extractCallChains` 新增 `depth` 参数（1-3），支持多跳调用关系追踪。默认 depth=1 保持向后兼容，depth=2/3 可递归展开上下游调用链。
- **递归数据结构**：`CallChainEntry` 新增 `upstream` 和 `downstream` 可选字段，支持嵌套调用关系表示。
- **Mermaid 多层可视化**：`generateCallChainMermaid` 支持递归生成多层调用图，节点按层级着色区分。

### Web 质量评估界面

- **搜索质量评估面板**：新增「搜索质量评估」可折叠面板，支持测试用例录入、批量评估、结果可视化。
- **评估指标展示**：显示 passRate、top1Recall、top5Recall、MRR 四项核心指标。
- **用例持久化**：支持保存/加载测试用例到 localStorage，每个项目独立存储。

### 项目列表自动同步

- **启动时自动同步后端已索引项目**：页面加载时自动调用 `/api/projects` 获取后端所有已索引项目并合并到前端项目列表，通过 API 或其他方式索引的项目无需手动添加即可出现在下拉列表中。

## [4.4.1] - 2026-05-28

### 修复

- **参考代码数量尊重用户选择**：移除智能估算 `estimateOptimalSources()` 对前端选择的覆盖。此前当用户使用默认值（10）时，后端会根据问题复杂度自动调整检索源数量（5~20），导致用户通过前端"参考代码数量"设置的值被忽略，存在上下文不足的情况。现在前端选择的值直接传递到搜索管线，仅在 `[1, qaMaxSourcesMax]` 范围内做 clamping。
- **前端参考代码数量上限同步**：前端 `max` 从 30 提升到 50，与后端 `qaMaxSourcesMax` 默认值一致，用户可以选择更大的检索源数量。

## [4.4.0] - 2026-05-28

### 跨语言搜索（符号级语义索引）

- **符号中文标签生成**：新增 `symbolLabeler.ts`，为英文代码符号名自动生成中文语义标签。使用 200+ 词条的代码领域英中词汇表，通过 camelCase/PascalCase 拆分 + 词汇翻译 + 组合短语，实现零延迟的本地标签生成。
- **语义索引增强**：`buildSemanticText` 接受完整 `SymbolInfo[]`，将中文标签注入 `chunk_semantic_fts`。索引后 FTS 天然支持中文搜索匹配英文代码，无需运行时 LLM 调用。
- **中英文同义词扩充**：`SYNONYM_GROUPS` 从 15 组扩展到 70+ 组，新增中英文双向映射（如 `order↔订单`、`ticket↔出票`、`endorse↔改签`），搜索时中文词自动扩展匹配对应英文词。

### 双轮搜索策略

- **QA 管线双轮搜索**：Round 1 用原始查询搜索（受益于语义标签可直接匹配中文），Round 2 用 LLM 提取的英文关键词补充搜索。两轮结果按 `filePath:startLine:endLine` 去重合并，显著提升跨语言搜索召回率。
- **Web 流式端点同步**：流式问答也支持双轮搜索，SSE 事件新增 `search_round2` 阶段。

## [4.3.9] - 2026-05-28

### 跨语言搜索优化

- **LLM 查询扩展**：当用户使用中文等非 ASCII 语言提问时，自动调用 LLM 提取可能相关的英文代码关键词（类名、方法名、包路径），附加到搜索查询中，显著提升中文问题→英文代码的搜索召回率。
- **查询扩展集成**：QA 管线和 Web 流式问答端点均支持查询扩展，扩展结果在 timing 中返回 `queryExpansionMs`，调试用字段 `expandedQuery` 可查看扩展后的查询。

### 索引稳定性

- **ensureFreshIndex 超时保护**：索引等待超时后自动返回缓存结果或最小 stub，不再阻塞搜索请求。
- **in-flight promise 超时**：复用已有索引 promise 最多等 60 秒，超时后清除 stuck promise 并重新开始，解决卡住的索引操作永远阻塞后续请求的问题。
- **projectQueue 清理 bug 修复**：修复 `indexPromise.catch(() => {})` 每次创建新对象导致等式比较永远 false 的队列泄漏 bug。

## [4.3.8] - 2026-05-28

### 问答质量优化

- **QA 默认 merged-file 上下文**：问答时自动合并同文件的多个代码片段，从磁盘读取连续范围，解决方法体被截断导致的回答不准确问题。
- **搜索片段截断放宽**：`clampSnippet` 上限从 1200 字符提升到 2400 字符，搜索结果保留更多上下文。
- **上下文 token 预算翻倍**：`qaMaxContextTokens` 默认值从 6000 提升到 12000，支持 merged-file 模式下完整方法体。

## [4.3.7] - 2026-05-27

### 新功能

- **全文件/合并文件上下文模式**：`ask_codebase` 新增 `contextMode` 参数（`"chunk"` / `"merged-file"` / `"full-file"`），支持将搜索命中的代码片段扩展为完整文件内容，解决跨函数逻辑截断导致的问答信息缺失问题。
- **搜索 Reranker 通用化**：MCP `search_context` 工具新增 `enableReranker` 参数，允许搜索结果使用 LLM 二次排序。
- **动态 perFileLimit**：搜索引擎根据查询类型自动调整每文件结果数限制（定义查找 5 个、引用查找 3 个、常规查询使用配置默认值）。

### 架构优化

- **统一 QA 管线**：提取 `QaPipeline` 服务（`src/core/llm/qaPipeline.ts`），MCP `ask_codebase` 与 Web QA 共用完整管线：
  - LLM Reranker（搜索结果二次排序）
  - 调用链自动提取与注入
  - QA 响应缓存
  - Smart TopK（根据问题复杂度自动调整检索源数量）
  - 上下文压缩
  - 超时与降级处理

## [4.3.6] - 2026-05-27

### 可配置性增强

- **Ask 限制可配置**：将 Ask Codebase 的多层数量限制从硬编码改为可配置，解决用户反馈的"查询不准确"问题：
  - `qaMaxSourcesDefault` (默认 10)：默认检索源数量
  - `qaMaxSourcesMax` (默认 50，原 20/30)：最大检索源数量上限
  - `qaMaxContextTokens` (默认 6000)：LLM 上下文 token 预算
  - `searchPerFileLimit` (默认 2)：每个文件最多保留的搜索结果数
  - `searchFanoutMultiplier` (默认 3)：搜索候选集扩展倍数
- 支持通过环境变量配置：`ACE_MCP_QA_MAX_SOURCES_DEFAULT`、`ACE_MCP_QA_MAX_SOURCES_MAX` 等。

### 稳定性增强

- **索引队列机制**：新增 per-project 索引队列 + in-flight 去重，防止并发索引导致的 "database is locked" 错误。同一项目的多个索引请求会自动串行执行，后续请求复用进行中的索引结果。

### 可观测性增强

- **后台索引进度 SSE**：新增 `GET /api/index/stream` 端点，实时推送索引进度事件：
  - `collect:start/done` - 文件收集阶段
  - `parse:start/progress/done` - 文件解析阶段
  - `index:start/progress/done` - 数据库写入阶段
  - `vector:start/progress/done` - 向量索引阶段
  - `semantic:start/done` - 语义索引阶段
  - `complete:done` - 索引完成
- **健康检查增强**：`/health` 端点新增丰富的统计信息：
  - `watching`: 是否启用文件监控
  - `projects`: 项目数量统计 (total, ready)
  - `index`: 索引统计 (totalFiles, totalChunks, totalSymbols, latestIndexAt)
  - `vector`: 向量搜索配置 (enabled, mode)

### 内部改进

- `IndexCoordinator` 新增 `projectQueue` 和 `inFlightIndex` Map 实现队列机制。
- `indexProject()` 方法重构为队列包装 + `runIndexProject()` 实际逻辑。
- 新增 `IndexProgressEvent`、`IndexProgressCallback` 类型导出。
- `Settings` 接口新增 5 个 Ask/Search 限制配置项。
- `settings.ts` 新增对应环境变量解析。

## [4.3.5] - 2026-05-27

### 搜索增强

- **LLM Reranker（可选）**：新增 LLM 二次排序功能，使用 LLM 对搜索结果按相关性重排序，提升搜索精度。通过 `enableLlmReranker: true` 配置开启，适用于对搜索准确性要求较高的场景。默认关闭以节省 token 消耗。

### 可视化增强

- **调用链可视化**：Ask Codebase 回答完成后，自动将调用链关系渲染为 Mermaid 流程图，可视化展示函数之间的调用关系（谁调用了它 → 目标函数 → 它调用了谁）。支持折叠/展开操作。

### 内部改进

- 新增 `llmReranker.ts` 模块，提供 `rerankWithLlm()` 函数。
- `Settings` 接口新增 `enableLlmReranker` 和 `llmRerankerMaxCandidates` 配置项。
- `LlmClient` 新增 `getModelName()` 方法。
- SSE `done` 事件新增 `callChains` 字段，返回完整调用链数据供前端渲染。
- 前端新增 `renderCallChainDiagram()` 函数，使用 Mermaid.js 渲染调用链图。
- HTML 引入 Mermaid.js CDN，新增 `#qa-callchain-diagram` 容器。
- CSS 新增 `.qa-callchain-*` 系列样式类。

## [4.3.4] - 2026-05-27

### 上下文增强

- **调用链分析**：Ask Codebase 在回答问题时自动提取搜索结果中符号的调用链（callers/callees），将上下游调用关系作为额外上下文传递给 LLM，帮助 LLM 理解代码的完整执行流程，提供更准确的回答。SSE 流式输出新增 `callchain` 阶段（🔗 图标），展示调用链分析进度。

### 内部改进

- 新增 `callChainExtractor.ts` 模块，提供 `extractCallChains()`、`extractSymbolsFromResults()`、`formatCallChainsForLLM()` 等函数。
- `buildQaUserPrompt()` 函数新增 `callChainContext` 参数，在 Source Code Snippets 前插入调用链上下文。
- SSE 流式输出新增 Phase 3 `callchain`，位于 search 和 summary 之间。
- 前端新增调用链阶段图标和标签（🔗 分析调用链...）。

## [4.3.3] - 2026-05-27

### 性能优化

- **Git 增量索引**：Git 项目增量索引时，使用 `git diff` 检测变更文件，而非全量文件系统扫描。首次索引后记录 commit SHA，后续索引只处理两次 commit 之间的差异 + 未跟踪文件。大型 Git 仓库（10k+ 文件）的增量索引速度可提升 10-100 倍。

### 工程优化

- **NDJSON 结构化日志**：日志文件输出改为 NDJSON 格式（每行一个 JSON 对象），便于使用 `jq`、ELK、Loki 等工具进行日志分析和聚合。控制台输出保持人类可读格式。

### 内部改进

- 新增 `gitHelper.ts` 模块，提供 `getGitChangedFiles()`、`getHeadCommit()`、`isGitRepository()` 等函数。
- SQLite `project` 表新增 `last_indexed_commit` 列，存储上次索引的 Git commit SHA。
- `updateProjectAfterIndex()` 方法增加 `lastIndexedCommit` 参数。
- 新增 `getLastIndexedCommit()` 方法。
- `IndexEventPayload.metadata` 新增 `gitOptimization` 字段，记录是否启用 Git 优化及当前 commit。
- `Logger.write()` 改为生成 NDJSON 格式，`appendFileSync` 写入 `JSON.stringify(entry)`。

## [4.3.2] - 2026-05-26

### 用户体验

- **相关问题推荐**：回答完成后自动推荐 3 个相关后续问题，点击即可填充到输入框，引导用户深入探索代码库。推荐算法基于回答中提取的代码实体（函数、类名）和文件名，生成如"XXX 的调用者有哪些？"、"XXX 和 YYY 是如何交互的？"等语义相关问题。

### 内部改进

- 新增 `generateRelatedQuestions()` 函数，从回答和问题中提取代码实体生成相关问题。
- SSE done 事件新增 `relatedQuestions` 字段。
- 前端新增 `setupRelatedQuestions()` 函数和 `#qa-related-questions` 容器。
- CSS 新增 `.qa-related-*` 系列样式类。

## [4.3.1] - 2026-05-26

### 性能优化

- **fast-glob 文件收集**：使用 fast-glob 替代手动递归遍历，单次获取文件列表和 stat 信息，collectMs 预计减少 70%。
- **批量事务写入**：新增 `writeFileIndexBatch()` 方法，将多个文件的数据库写入合并为单一事务，indexMs 预计减少 80%。
- **SQLite 配置优化**：
  - `busy_timeout = 30000` - 消除 "database is locked" 错误
  - `cache_size = -128000` - 增加缓存到 128MB
  - `mmap_size = 268435456` - 启用 256MB 内存映射
  - `wal_autocheckpoint = 10000` - 减少 checkpoint 频率
- **IgnoreManager 缓存**：缓存 shouldIgnore 结果，避免重复正则匹配。

### 内部改进

- 新增 `fast-glob` 依赖。
- `fileCollector.ts` 完全重写，使用 fast-glob 的 stats 选项。
- `indexCoordinator.ts` 改为先并行读取解析，再批量写入数据库。
- `DB_WRITE_BATCH_SIZE = 50`：每 50 个文件一次事务提交。

## [4.3.0] - 2026-05-26

### 搜索增强

- **智能 Sources 数量**：根据问题复杂度自动调整检索源数量。简单查找类问题（"什么是"、"在哪里"）使用 5 个源；复杂架构类问题（"流程"、"原理"、"调用链"）自动扩展到 15-20 个源，在保证回答质量的同时减少 token 消耗。

### 工程优化

- **LLM 响应缓存**：新增 `QaCache` 类，基于问题 + 源码哈希生成缓存 key，相同问题 5 分钟内直接返回缓存结果（仍以流式方式展示），大幅降低重复提问的响应延迟和 token 消耗。
- **思考过程实时展示**：DeepSeek 模型的 `reasoning_content` 现以灰色斜体实时显示在生成中区域，回答完成后自动折叠为摘要，方便了解 LLM 推理过程。

### 内部改进

- 新增 `estimateOptimalSources()` 函数，支持中英文问题复杂度检测。
- 新增 `QaCache` 类，提供 `get()`、`set()`、`hashSource()`、`getStats()` 方法。
- 前端新增 `.qa-thinking-inline`、`.qa-thinking-collapsed` 样式类。
- SSE 流式响应新增 `isThinking` 字段区分思考内容和正式回答。

## [4.2.9] - 2026-05-26

### 性能优化

- **搜索结果懒加载**：代码 snippet 默认折叠显示，点击"查看代码"按钮展开。大量搜索结果时页面更流畅，减少 DOM 渲染负担。
- **向量增量更新**：`vectorIndexingMode: eager` 模式下，文件索引后立即生成 embedding，无需等待 warm_index。

### 稳定性增强

- **错误分类展示**：区分网络错误、超时、LLM 服务错误、索引错误四类，显示对应图标和排查建议，方便用户自助定位问题。
- **Token 用量统计**：新增会话级 token 累计统计，显示总提问次数、输入/输出 token 数量，支持一键重置。

### 内部改进

- 前端新增 `classifyError()` 函数，根据错误信息关键词自动分类错误类型。
- 前端新增 `sessionTokenUsage` 对象和相关函数，使用 LocalStorage 持久化会话统计。
- `renderSourceCard()` 默认生成折叠状态的代码块，`toggleSnippet()` 支持三态切换（折叠→预览→全部→折叠）。
- CSS 新增 `.qa-error-card`、`.session-token-stats` 等样式类。

## [4.2.8] - 2026-05-26

### 功能增强

- **全新中文界面**：页面布局重新设计，所有按钮和提示改为中文，功能分区更清晰直观。
- **停止按钮**：问答过程中可随时点击"停止"中断 LLM 生成，保留已生成的部分答案。
- **Enter 键提交**：在问答框和搜索框中按 Enter 直接提交（Shift+Enter 换行）。
- **搜索历史快速填充**：点击历史记录可同时填充搜索框和问答框，方便重复查询。

### 界面改进

- 主页面采用左右双栏布局：左侧为核心功能（项目选择、智能问答、代码搜索），右侧为辅助功能（项目管理、文件查看、配置）。
- 智能问答卡片高亮显示，作为核心功能突出展示。
- 高级选项默认折叠，减少界面干扰。
- 调试功能收纳到折叠面板中，保持界面简洁。
- 新增渐变色设计，视觉体验更现代。

### 内部改进

- 前端 Ask handler 重构为 `runAskQuestion()` 函数，便于复用和测试。
- 新增 `currentEventSource` 全局变量跟踪 SSE 连接状态。
- 新增 `qa-stop` 按钮事件处理器。
- 添加 Enter 键事件监听器支持快捷提交。

## [4.2.7] - 2026-05-26

### 功能增强

- **Ask 按钮默认流式响应**：移除单独的 "Stream" 按钮，"Ask" 按钮现默认使用 SSE 流式响应，答案逐 token 显示，无需额外点击。

### 内部改进

- 前端 Ask handler 重构为 SSE 模式，复用 `/api/qa/ask/stream` 接口。
- 移除冗余的 `run-ask-stream` 事件处理器。

## [4.2.6] - 2026-05-26

### 功能增强

- **项目列表持久化**：已添加的项目自动保存到 LocalStorage，刷新页面后下拉列表自动恢复，无需重复添加。
- **删除项目按钮**：新增 "🗑 Del" 按钮，可从下拉列表中移除不再需要的项目（索引数据保留在磁盘）。
- **代码语法高亮**：搜索结果 snippet 现支持语法高亮，根据语言类型（JavaScript/Java/Python/.NET）着色关键字、字符串、注释、数字等。
- **搜索词高亮**：搜索词在 snippet 中以黄色背景高亮显示，便于快速定位匹配位置。

### 内部改进

- 前端新增 `getStoredProjects()` / `addStoredProject()` / `removeStoredProject()` 函数管理项目列表。
- 前端新增 `highlightSyntax()` 函数，支持 JavaScript/Java/Python/.NET 四种语言的基础语法高亮。
- CSS 新增 `.syn-keyword` / `.syn-string` / `.syn-comment` / `.syn-number` / `.syn-decorator` / `.search-highlight` 样式类。

## [4.2.5] - 2026-05-26

### 功能增强

- **前端流式问答 (SSE Streaming)**：新增 "Stream" 按钮，使用 EventSource 接收 `/api/qa/ask/stream` 的 SSE 流，答案逐 token 显示，体验更流畅。
- **对话持久化**：多轮对话历史现存储到 LocalStorage，刷新页面后自动恢复，支持跨会话追问。
- **搜索结果去重增强**：新增 `mergeOverlappingResults()` 函数，自动合并同文件内行号重叠超过 50% 的 snippet，减少冗余结果。
- **项目摘要增量更新**：`SummaryGenerator` 通过 content hash 检测模块变更，未变更的模块复用缓存的摘要，节省 LLM token 消耗。

### 性能优化

- **远程 Embedding 超时保护**：`RemoteEmbeddingProvider.embedBatch()` 支持 `AbortSignal`，超时时真正中断请求而非仅 abandon promise。

### 内部改进

- `ModuleSummary` 新增 `contentHash` 字段，用于增量更新检测。
- `SummaryGenerationResult` 新增 `regeneratedModules` 和 `cachedModules` 字段，便于观察增量更新效果。
- 前端新增 `saveQaHistory()` / `clearQaHistory()` 函数管理 LocalStorage 中的对话历史。
- 前端 Stream 按钮复用已有的 SSE 后端，无需额外接口。

## [4.2.4] - 2026-05-26

### 功能增强

- **LLM 流式响应 (SSE Streaming)**：新增 `/api/qa/ask/stream` 端点，支持 Server-Sent Events 流式返回，前端可逐 token 显示生成进度。
- **多轮对话支持**：Ask Codebase 现支持上下文追问，自动保留最近 6 轮对话历史，新增"🔄 New"按钮清空对话。
- **代码引用高亮**：LLM 回答中的 `[N]` 引用可点击跳转到对应源码卡片，卡片高亮 2 秒便于定位。
- **LLM 降级策略**：当 LLM 超时或不可用时，返回降级响应（`fallback: true`），前端显示警告提示并展示检索结果供用户参考。
- **RAG 上下文压缩**：新增 `compressContext()` 函数，按 score 排序并截断低分 snippet，确保 context 不超过 6000 tokens。

### 性能优化

- **Query Embedding 缓存**：`EmbeddingProvider` 新增 `embedQuery()` 方法，支持 5 分钟 TTL 缓存，避免重复 query 重算 embedding。
- **LLM 超时控制**：`LlmClient.complete()` 支持 `timeoutMs` 和 `fallbackOnTimeout` 参数，使用 `AbortController` 实现真正的请求取消。

### 内部改进

- `LlmClient` 新增 `streamComplete()` async generator 方法，解析 SSE 流返回 token/done/error 事件。
- `qaPrompt.ts` 新增 `QaConversationTurn`、`buildQaMessagesWithHistory()`、`estimateTokens()`、`compressContext()` 导出。
- `EmbeddingProvider` 接口新增 `embedQuery()`、`getQueryCacheStats()`、`clearQueryCache()` 方法。
- 前端 `renderSourceCard()` 生成的卡片现带 `id="source-N"` 属性，支持引用跳转。
- 默认 timeout 从 60s 调整为 120s，max sources 上限从 20 调整为 30。

## [4.2.3] - 2026-05-25

### 性能优化

- **并行 FTS 搜索**：将 lexical、semantic-fts、unicode、symbol、path 五个搜索阶段并行化（`Promise.all`），减少串行等待时间。
- **候选预过滤（Candidate Prefiltering）**：向量搜索利用 FTS 阶段已返回的 chunkId 作为候选集，将 O(n) 全量向量扫描缩减为 O(candidates)，大幅降低大项目语义搜索延迟。
- **索引预热 API**：新增 `warm_index` MCP 工具和 `POST /api/index/warm` 端点，允许显式触发向量索引的批量生成，避免首次搜索时的延迟抖动。

### 内部改进

- `SearchResult` 新增 `chunkId` 字段，便于跨搜索阶段追踪候选。
- `SearchDiagnostics.vectorIndex` 新增 `prefiltered` 和 `prefilteredCandidates` 诊断字段。
- `searchByText` / `searchBySemantic` 返回 `chunkId`，`searchByVector` 支持 `candidateChunkIds` 参数。
- `TestProjectEnvironment` 接口导出 `embeddingProvider`，方便测试 warm_index 端点。

## [4.0.5] - 2026-05-22

### 改进

- **settings.toml LLM 配置模板**：初次创建或已有文件缺少 LLM 字段时，自动追加带注释的 LLM 配置段（含 API URL、Key、Model 等），注释中列出了 OpenAI / OneAI / Ollama 等常见配置示例，用户直接改文件即可切换模型平台。

## [4.0.4] - 2026-05-22

### 改进

- **LLM 配置持久化**：LLM 配置（`llmApiUrl`、`llmApiKey`、`llmModel`、`llmMaxTokens`、`llmTemperature`）现在从 `~/.ace-mcp/settings.toml` 读取，优先级为 环境变量 > TOML 配置 > 默认值。
- **Web 配置写回 TOML**：通过 `POST /api/llm/config` 修改 LLM 配置时，同时更新内存和 `settings.toml`，重启后依然生效，方便切换模型平台。
- **初始配置完整**：首次运行生成的 `settings.toml` 包含 LLM 配置项模板。

## [4.0.3] - 2026-05-22

### 改进

- **RAG 问答分步进度**：前端分步调用 index → search → LLM，每步完成即时更新 UI，搜索完成后立即展示检索到的源码卡片，无需等 LLM 回答完毕。
- **交互简化**：问题输入和 Ask 按钮并排，高级参数（Max sources、Timeout、Include summary）折叠在 Advanced options 中，一键即可提问。
- **Code Summary 说明优化**：详细解释了摘要功能的用途和产出文件。

### 修复

- 移除不可靠的 SSE 流式推送（Express 5 不 flush），改为前端分步 REST 调用实现实时进度。

## [4.0.2] - 2026-05-22

### 改进

- **RAG 问答流式进度展示**：后端改为 SSE 流式推送，前端实时显示每个阶段（索引检查 → 代码搜索 → 摘要加载 → LLM 生成）的进度和耗时。
- **超时控制**：用户可设定超时秒数（10-300s，默认60s），前后端双重超时保护，超时自动中断并提示。
- **功能说明增强**：Code Summary 和 Ask Codebase 面板增加详细功能描述；Max sources 和 Timeout 参数增加内联说明。

## [4.0.1] - 2026-05-22

### 改进

- **Web 调试面板 RAG 问答体验优化**：
  - 回答区支持 Markdown 渲染（代码块、行内代码、标题、列表、粗体、引用）
  - 源码引用以卡片形式展示（语言 badge、行号、相关度进度条、snippet 预览）
  - 加载过程增加脉冲动画 + 实时计时器
  - 完成后显示统计指标（耗时、prompt/completion tokens、源码数）
  - 原始 JSON 折叠在可展开区域内
  - 新增 LLM Config、Code Summary、Ask Codebase 三个交互面板

## [4.0.0] - 2026-05-22

### 新增

- **文档联合索引 MVP**：`.md` / `.mdx` 文件纳入搜索管线，与代码统一检索；新增 `markdown` 语言适配器（无符号/import 提取）。
- **LLM API 集成**：独立的 LLM 配置（`ACE_MCP_LLM_API_URL` / `ACE_MCP_LLM_API_KEY` / `ACE_MCP_LLM_MODEL`），支持 OpenAI 兼容接口；运行时可通过 `POST /api/llm/config` 动态更新。
- **代码摘要生成**：新增 `generate_summary` MCP 工具，自动按目录分模块、调用 LLM 生成模块摘要和项目架构概览，持久化到 `{projectRoot}/.ace-mcp/summaries/`（`project-summary.json`、`architecture.md`、`modules/*.md`）。
- **摘要查询**：新增 `get_summary` MCP 工具，无需 LLM 即可读取已生成的摘要数据。
- **语义问答 RAG**：新增 `ask_codebase` MCP 工具，基于代码搜索 + 文档 + 摘要上下文，调用 LLM 合成回答并附带源码引用。
- **Web 调试端点**：新增 `GET/POST /api/llm/config`、`POST /api/summary/generate`、`GET /api/summary`、`POST /api/qa/ask` 共 5 个端点。

## [3.9.0] - 2026-05-21

### 新增

- **符号类型扩展**：新增 `constructor`、`field`、`property` 符号类型，覆盖更完整的代码结构。

### 改进

- **Java 适配器增强**：
  - 提取构造函数（constructor）和字段（field）作为独立符号
  - 追踪 `extends` / `implements` 类型继承关系，生成 type usage
  - 提取注解使用（`@Autowired`、`@Service` 等），建立 usage 关联
  - 字段类型推断增强：import-resolved 类型名用于调用图候选
  - 方法内局部变量类型追踪（非 `new` 赋值）
  - 跳过注释行，减少误匹配
  - 静态导入生成额外 usage 记录

- **Python 适配器增强**：
  - 装饰器使用追踪（`@app.route`、`@classmethod` 等），生成 usage 关联
  - 基类提取（`class Foo(Base):`），建立 type usage
  - 参数和返回值类型提示追踪（`def bar(x: int) -> str:`），生成 type usage
  - 多行 import 支持（括号和反斜杠续行）
  - 模块级 lambda 赋值识别为 function 符号
  - import 别名映射用于 usage 候选名解析

- **.NET 适配器增强**：
  - 提取 `struct`（映射为 class 符号）、`property`、`constructor`、`delegate`、`event`
  - 支持 `using static`、`using alias`、`global using` 语法
  - attribute 使用追踪（`[Authorize]` 等），生成 usage 关联
  - 基类/接口继承关系提取（`class Foo : Bar, IFoo`），建立 type usage
  - 属性类型推断生成 type usage
  - 跳过注释行，减少误匹配

## [3.6.0] - 2026-05-14

### 新增

- **语言级符号解析**：索引阶段新增 `imports` / `usages` / `canonicalName` / `modulePath` 持久化，并在增量索引后解析 symbol graph，definition/reference 查找优先走已解析符号关系。
- **调用关系工具**：新增 `find_callers` 与 `find_callees` MCP 工具及对应 Web API，支持返回 caller/callee 命中、owner symbol、resolved symbol 和统一 envelope 结构。
- **质量指标化**：`evaluate_search_quality` 摘要新增 `top1Recall`、`top5Recall`、`meanReciprocalRank`，可直接用于回归对比。

### 改进

- JavaScript/TypeScript AST 分析扩展到 import/usage 解析，并为 Java / Python / .NET 适配器补齐轻量调用与类型推断。
- `find_references` 现在优先返回已解析 symbol usage，只有图中无命中时才回退到 lexical 搜索，结果更稳定。
- Web 调试面板工具目录与 HTTP 端点扩展到 callers/callees，MCP 与 Web 调试入口继续保持一致。

### 测试

- 新增 Python 语言级 reference/call graph 回归测试。
- 新增 callers/callees Web API 集成测试，并补充质量指标断言。

## [3.7.0] - 2026-05-15

### 新增

- **多跳调用图**：`find_callers` 与 `find_callees` 新增 `depth` 参数，支持最多 5 层的 caller/callee 展开，并在结果中返回 `hopCount` 与 `symbolPath`。

### 改进

- **跨文件引用精度提升**：namespace import、模块别名、wildcard/module import 的解析优先级提高，同名跨文件符号会优先按导入上下文和模块路径收敛。
- **调用图遍历**：调用图查询改为循环安全的逐层遍历，结果按 hop 优先级稳定排序，避免深层节点把直连关系挤掉。
- **Web / MCP 对齐**：`find_callers` / `find_callees` 的 MCP 工具与 Web API 同步支持多跳参数，并暴露深度统计信息。

### 测试

- 新增 JavaScript namespace import + 同名符号歧义场景下的 reference 精度回归测试。
- 新增多跳 caller/callee 遍历的搜索服务与 Web API 集成测试。

## [3.8.0] - 2026-05-20

### 新增

- **索引新鲜度策略**：新增 `indexFreshness` 配置（`always` / `stale` / `manual`），`stale` 模式下搜索工具在索引仍新鲜时跳过全量扫描，大幅减少搜索延迟。
- **诊断管理工具**：新增 `cache_stats`、`clear_project_index`、`list_symbols` MCP 工具，支持缓存诊断、索引清除和符号列表查看。
- **可配置参数暴露**：新增 `indexFreshnessSeconds`、`searchCacheTtlMs`、`searchCacheMaxSize`、`vectorCacheMaxProjects`、`searchFanoutLimit` 配置项，支持 TOML 和环境变量。

### 改进

- **向量搜索性能**：Top-K 堆替代全量排序（O(n) → O(n log K)），查询向量预转 Float32Array 加速余弦相似度计算。
- **符号图增量解析**：`resolveSymbolGraph` 支持仅处理变更文件的 import/usage，新增 suffix 索引替代 O(n) filter 扫描。
- **搜索缓存全模式覆盖**：semantic/hybrid 模式在 indexVersion 不变时启用缓存（此前完全不走缓存），缓存结构从 flat Map 改为嵌套 `Map<projectId, Map<key, entry>>` 提升清理效率。
- **错误处理统一**：`AppError` 扩展 `cause` / `statusCode` / `retryable`，Web API 按错误码映射 HTTP 状态码（不再全部 500），结构化查询解析错误类型化。
- **Watcher 脏路径追踪**：文件变更事件标记项目为 dirty，配合索引新鲜度策略实现精确的缓存失效。

### 测试

- 更新 semantic 缓存测试以适配全模式缓存覆盖行为。

## [3.5.0] - 2026-05-12

### 新增

- **结构化查询语言**：`search_context` 现支持 `AND` / `OR` / `NOT` 布尔运算和 field-scoped 子句（`symbol:`、`path:`、`content:`），可直接组合路径、符号与内容约束。
- **代码导航工具**：新增 `find_definition` 与 `find_references` MCP 工具，并同步提供 Web API，支持基于现有符号索引做轻量 definition/reference 定位。
- **搜索质量评估**：新增 `evaluate_search_quality` 工具与 Web API，可批量执行预期文件断言，输出通过率和逐 case 结果，便于离线回归评估搜索质量。

### 改进

- 结构化查询按文件粒度执行布尔过滤，并与现有搜索重排、片段展开和统一 envelope 返回兼容。
- Web 调试面板工具目录与 HTTP 端点扩展到 definition/reference/quality evaluation，MCP 与 Web 调试入口保持一致。

### 测试

- 新增结构化查询、definition/reference 检索、质量评估流程的搜索服务回归测试。
- 新增 Web definition/reference/evaluation API 集成测试。

## [3.4.0] - 2026-05-10

### 新增

- **远程 Embedding API Provider**：支持 OpenAI 兼容的远程 Embedding API（如 `text-embedding-3-small`），通过环境变量 `ACE_MCP_EMBEDDING_PROVIDER=remote` 启用。失败时自动回退到内存哈希向量。
- **文件监听自动索引**：索引完成后自动启动文件监听（`fs.watch`，2500ms 防抖），代码改动后自动触发增量索引。可通过 `autoWatch` 配置项或 `ACE_MCP_AUTO_WATCH` 环境变量控制。
- **Web API 新增**：`POST /api/watch/start` 和 `POST /api/watch/stop` 端点，支持手动控制文件监听状态。

### 改进

- **EmbeddingProvider 依赖注入**：`IndexCoordinator` 和 `SearchService` 改为通过构造函数注入 `EmbeddingProvider`，替代原有的模块级单例模式，便于后续扩展不同的向量后端。

### 新增环境变量

- `ACE_MCP_EMBEDDING_PROVIDER`：设置 `remote` 启用远程 Embedding API
- `ACE_MCP_EMBEDDING_API_URL`：远程 Embedding API 地址
- `ACE_MCP_EMBEDDING_API_KEY`：远程 Embedding API 密钥
- `ACE_MCP_EMBEDDING_MODEL`：远程 Embedding 模型名（默认 `text-embedding-3-small`）
- `ACE_MCP_AUTO_WATCH`：是否自动启用文件监听（默认 `true`）

### 测试

- 新增 `RemoteEmbeddingProvider` 单元测试（mock fetch，验证请求/回退/维度缓存）
- 新增文件监听 API 集成测试

## [3.3.0] - 2026-04-29

### 新增

- MCP 工具返回统一升级为 `meta / request / data / stats / notes` 结构，并同时通过 `content.text` 与 `structuredContent` 暴露同一份 JSON。
- 搜索结果新增结构化诊断信息，包括查询分析、执行阶段耗时、候选量、结果来源分布与向量命中状态。
- Web 调试面板增加结果摘要卡片，便于快速查看搜索耗时、候选数、索引总耗时与向量模式。
- 搜索结果缓存：新增 LRU 缓存（最大 100 条，TTL 60s），支持 lexical/auto 模式搜索结果复用。

### 改进

- 向量索引默认改为 `lazy`：增量索引不再为每个 chunk 预先生成向量，改为首次 `semantic / hybrid` 查询时按需补齐，显著降低大仓库索引开销。
- 向量检索改为稳定的哈希向量实现，并增加项目级向量缓存，避免重复查询反复拉取和计算全量向量。
- 项目 `index_version` 现在仅在实际索引内容发生变化时递增，避免无变更增量同步频繁打穿缓存。
- 索引事件与搜索响应补充阶段耗时、向量模式和失败提示，便于判断慢点来自扫描、索引、重排还是懒加载向量。
- Web `/api/index-project`、`/api/search-context`、`/api/project-stats` 与 `/api/file-snippet` 的返回结构与 MCP 工具保持一致。
- **向量质量提升**: 维度从 128 增加到 256，采用双重 hash 减少碰撞，添加 bigram 特征增强局部顺序感知。
- **向量缓存 LRU**: 最多缓存 10 个项目的向量，避免内存无限增长。
- **Float32Array 存储**: 向量直接使用 Float32Array 存储，避免转换为 number[] 的内存翻倍开销。

### 测试

- 增加懒向量生成、向量缓存命中与 Web 新响应结构的回归测试。

## [3.0.1] - 2026-04-03

### 新增

- 新增 `--version` 与 `/api/runtime`，便于宿主升级后确认当前进程版本、PID 与运行时长。

### 改进

- 进程启动/关闭增加运行诊断与优雅退出日志，便于 MCP 宿主重连排查。
- `batchSize` 现在用于并发文件收集与变更文件索引，降低大仓库增量扫描开销。
- 索引与搜索日志增加分段耗时字段，方便定位性能瓶颈。
- Web 调试面板补充 runtime 快捷入口，并修复 `/api/search-context` 未接受 `semantic` 模式的问题。

### 测试

- 增加 CLI 版本参数、Web runtime 接口、混合标识符查询保护的回归测试。

## [3.0.0] - 2026-04-03

### 新增

- 增加自动化回归测试，覆盖 Unicode 查询分析、索引/搜索过滤、metadata 返回模式与文件片段安全边界。

### 改进

- 查询分析现在保留 Unicode / 中文 token，提升自然语言检索可用性。
- 源码解码优先保留有效 UTF-8，避免包含中文的源码在索引时被误判编码。
- `get_file_snippet` 与 `project_stats` 统一项目根路径规范化，并阻止片段读取越出项目根目录。
- `search_context` 在 `auto` 模式下遇到明显的复合代码标识符查询时，会跳过高开销的 semantic 分支，避免大仓库混合查询触发 MCP 请求超时。

## [2.0.0] - 2026-03-23

### 新增

- `search_context` 支持 `includeContextLines`，可按命中位置展开上下文代码片段。
- `search_context` 支持 `languages` 与 `pathPrefix` 过滤条件。
- 搜索结果新增紧凑的 `explanation` 字段，用于解释命中来源、token 覆盖、路径/符号匹配类型。
- Web 调试面板支持上下文行、语言和路径前缀过滤调试。

### 改进

- 索引流程升级为文件级容错，单文件失败不再中断整次索引。
- `index_project`、`search_context`、`project_stats` 现在都会暴露索引失败诊断摘要。
- 搜索排序加入查询感知重排，优化精确路径、符号名、文件名和多信号重合结果的排序质量。
- `get_file_snippet` 行区间处理增加边界裁剪，减少越界片段问题。

### 保持能力

- 本地项目扫描与 `.gitignore` 过滤。
- 增量索引。
- `SQLite + FTS5` 全文检索。
- 轻量符号抽取。
- MCP 标准协议接入与可选 Web 调试面板。
