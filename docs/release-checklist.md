# ace-mcp Release Checklist

## v4.10.12（当前发布状态）

2026-12-29 已发布 [Gitee Release](https://gitee.com/AndrewFengCode/ace-mcp/releases/tag/v4.10.12) 和 [GitHub Release](https://github.com/0215AndrewFeng/ACE-MCP/releases/tag/v4.10.12)。两个带注释的标签均指向 `bf7c1a4e3e835360bf6f73ba048f169ca19cf82e`。

- 发布快照通过 435 项测试、35 项编译后 Worker 测试和 13 项本地评测。隔离安装后用 32 个客户端完成 1,000 次调用，服务重启后连接恢复。
- 两端公开下载的 `ace-mcp-4.10.12.tgz` 与本地产物逐字节一致。大小 487292 字节，SHA-256 为 `10fa6f6b8dfbdebdfa0833e0839e9733624c3bac9b1fb0e6f6cdb1b88830e41d`。
- 本机 CLI 与 8787 服务均已升级。Windows 自包含包需在 Windows x64 和 Node.js 22 环境另行构建验证。

## v4.10.11 发布记录

2026-12-26 已发布 [Gitee Release](https://gitee.com/AndrewFengCode/ace-mcp/releases/tag/v4.10.11) 和 [GitHub Release](https://github.com/0215AndrewFeng/ACE-MCP/releases/tag/v4.10.11)。

- Darwin arm64、Node.js 24.14.0 上全量测试 431/431、构建后 worker 35/35、本地评测 13/13。构建、安装脚本语法、doctor、密钥扫描、8/16/32 并发基准及隔离 tgz 安装验证均通过。
- 两端 master 在发布时均指向 `9fbf956b5ce4780f5905eddb0a31751edc833cb8`，带注释的 `v4.10.11` 标签对象均为 `ebacd45a09ed49554f71af5132f172fa2cdc8a28`，解析到同一发布提交。后续发布记录单独提交到 master。
- Gitee Release #1515551（附件 #4357096）与 GitHub Release #497507616（附件 #941588634）均为最新正式版，标题和正文一致。两端公开下载的 `ace-mcp-4.10.11.tgz` 均为 482830 字节，SHA-256 均为 `3bcce7461088055b6b95f3002e7b949afd54039e6ea045b89fb0ac8b2d19e487`。
- 本机 NVM 与基础 PATH 下的全局命令均返回 4.10.11。LaunchAgent 重启后 77/77 个项目已就绪，watcher 正常，启动维护队列已清空，租约已释放。

## v4.10.12 验证与发布步骤

本次仅发布 tgz。以下同时要求 Windows ZIP 的命令适用于双产物齐备后。单独发布 tgz 时使用托管平台的 Release 接口，正文及附件清单应与实际发布内容一致。

Windows 产物补齐后，在 Windows x64 + Node.js 22 主机运行 `npm run release:check` 可串行执行完整组合门禁。该命令包含 `release:win` 和 Windows ZIP smoke，因此 Darwin 主机应按下文分别运行可用门禁，不能把部分通过记录成完整 release check 通过。

1. 确认版本号已同步到 `package.json`、`package-lock.json`、`src/version.ts`、README 与 CHANGELOG。
2. 运行质量门禁：

```bash
npm test
npm run test:dist-worker
npm run build
node dist/index.js --version
node dist/index.js --doctor
bash -n scripts/install-macos.sh
```

3. 生成 npm/tgz 包：

```bash
npm run release:pack
```

`release:pack` 默认使用仓库内 `.npm-cache/`，避免本机全局 npm cache 权限问题影响打包。

4. 在 Windows x64 + Node.js 22 环境生成自包含 Windows zip 包：

```bash
npm run release:win
```

打包器必须使用 Node.js 22，且当前 `node_modules` 中必须已有可加载的 `better-sqlite3` 原生绑定。产物会内置同一个 `node.exe`、裁剪后的生产依赖和根目录启动脚本，不在用户机器执行 npm 安装。

截至本清单更新时尚未补齐 v4.10.12 Windows ZIP；必须稍后在 Windows x64 + Node.js 22 主机执行构建、原生绑定加载和 smoke 验证，Darwin 主机结果不能替代该门禁。

5. 检查 Gitee token 是否误入源码、git history 或打包产物。该命令不会打印 token 内容：

```bash
npm run security:secrets
```

6. 运行安装包 smoke test 与 benchmark smoke：

```bash
npm run release:smoke
npm run release:benchmark
```

`release:smoke` 会临时全局安装当前 tgz；同时把 Windows ZIP 解压到隔离目录，在 PATH 不包含 Node/npm 的条件下验证 `ace-mcp --version`、`ace-mcp --doctor`、`ace-mcp-web` 与 `/health`。
`release:benchmark` 启动隔离临时 Web 服务与 full index，并分别执行 8/16/32 搜索并发。每档必须取得足量非空且稳定的搜索结果，记录 p50/p95/p99、吞吐、queueMs、timeout/error；during-index 还必须观察到 active indexing，取得至少 20 个 `/health` 和至少 20 个 `/api/projects/resolve` 有效样本。search p95/p99 默认不高于 5000ms，health p95 不高于 1000ms，resolve p95 不高于 2000ms，且 watcher retry/circuit、maintenance lease loss/renewal failure 与请求超时均为 0。

对真实运行实例复验：

```bash
npm run benchmark:search -- --base-url http://127.0.0.1:8787 --project /absolute/project/path --query FlowSwitcher --during-index
```

7. 检查包内容：

```bash
tar -tf ace-mcp-4.10.12.tgz > /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/dist/index.js" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/dist/web/routes/mcpRoutes.js" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/dist/core/storage/sqliteIndexWorker.js" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/dist/web/static/js/app.js" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/dist/web/static/css/main.css" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/install-macos.sh" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/configure-codex.mjs" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/verify-release-assets.mjs" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/check-secrets.mjs" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/publish-gitee-release.mjs" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/start-web.cmd" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/README-WINDOWS.md" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/smoke-release.mjs" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/benchmark-search.mjs" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/reindex-projects.mjs" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/repair-fts.mjs" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/scripts/prune-index-history.mjs" /tmp/ace-mcp-tgz-files.txt
rg -Fx "package/dist/core/storage/indexHistory.js" /tmp/ace-mcp-tgz-files.txt

unzip -Z1 release/ace-mcp-v4.10.12-win-x64.zip > /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/dist/index.js" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/dist/core/storage/sqliteIndexWorker.js" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/dist/web/static/js/app.js" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/dist/web/static/css/main.css" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/runtime/node.exe" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/node_modules/better-sqlite3/build/Release/better_sqlite3.node" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/ace-mcp.cmd" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/ace-mcp-web.cmd" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/start-web.cmd" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/doctor.cmd" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/README-WINDOWS.md" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/scripts/reindex-projects.mjs" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/scripts/repair-fts.mjs" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/scripts/prune-index-history.mjs" /tmp/ace-mcp-win-files.txt
rg -Fx "ace-mcp-v4.10.12-win-x64/dist/core/storage/indexHistory.js" /tmp/ace-mcp-win-files.txt
```

8. 提交、打 tag 并推送：

先核对工作区，只暂存本版本明确涉及的路径；如范围有增减，逐项调整下面的 pathspec，不得使用全仓库无差别暂存：

```bash
git status --short
git add -- \
  CHANGELOG.md README.md ROADMAP.md docs/release-checklist.md \
  package.json package-lock.json \
  scripts/README-WINDOWS.md scripts/package-windows.mjs scripts/install-macos.sh \
  scripts/configure-codex.mjs src/config/cli.ts src/config/packageManifest.test.ts \
  src/test/configureCodexCli.test.mjs src/version.ts src/web/app.ts \
  src/web/routes/mcpRoutes.ts src/web/mcp.test.ts tasks/todo.md tasks/lessons.md
git diff --cached --name-status
git diff --cached --check
git diff --cached
git commit -m "feat: release v4.10.12 shared Streamable HTTP MCP service"
git tag -a v4.10.12 -m "v4.10.12"
git push origin master
git push origin v4.10.12
git push github master
git push github v4.10.12
```

只有在 staged diff 的文件范围和内容均确认属于 v4.10.12、且对应平台门禁完成后，才执行 commit/tag/push。推送后必须分别核对 `origin/master`、`github/master` 和两端 tag peeled commit。

9. 创建 Gitee 与 GitHub Release，保持 title、说明、发布状态和附件一致，并验证真实下载链路：

```bash
GITEE_TOKEN=<your-token> npm run release:publish -- --version 4.10.12
```

`release:publish` 默认会在上传后运行 `release:verify-assets`。如需单独复验：

```bash
npm run release:verify-assets -- --version 4.10.12
```

GitHub 使用 `gh release create v4.10.12 ace-mcp-4.10.12.tgz --repo 0215AndrewFeng/ACE-MCP --title "v4.10.12" --notes-file <release-notes>`；Windows ZIP 未通过平台门禁时，两端都不得上传或声称已验证该资产。
