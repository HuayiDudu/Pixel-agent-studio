# Pixel Agent Studio · DSH bundle

把本地 **Pixel Agent Studio** 核心接到 DeepSeek Harness。本目录是一个只做配置的 DSH bundle：插入一条 `@deepseek-ai/dsh-mcp-client`，把 21 个 `mcp__pixel__*` 工具接进 Agent。

## 安装

前置：Node.js ≥ 24、pnpm，以及一份本仓库的克隆。

```bash
# 在仓库根目录
pnpm install     # 同时生成 dsh-bundle/cordis.patch.yml 的本机连接配置
pnpm start       # 启动核心；日志打印 MCP 地址与 Web 画布
```

然后在 DSH 里 **Plugins → Add plugin** 选择本目录（或 `plugin_manager install_bundle`，target 为 `dsh-bundle` 的绝对路径）。新会话应出现 `mcp__pixel__*` 工具，`pixel` 也会作为 MCP 资源服务器出现。

## 连接配置

- `cordis.patch.yml` 提交的是**无凭据占位版**，保证干净仓库可以直接安装。
- `pnpm install`（prepare）、`pnpm setup`、`pnpm start` 都会用本机 token 与端口覆盖它。
- 覆盖后本文件在工作区里显示为已修改是正常的；**不要把带 token 的版本提交回仓库**（CI 会扫描 `pas-<36 位十六进制>` 形态的 token）。
- 换端口或数据目录后重新运行 `pnpm start`（或 `pnpm setup`），再重启 DSH。

## 内置技能

本 bundle 除了接入 21 个工具，还带一个技能 `pixel-art`：插件加载时由 `skill/index.js` 把它注册进 DSH 技能目录，模型在画像素画时按需加载。技能覆盖四件事——插件是什么、绘画流程、像素画手艺与工具陷阱、14 个错误码的处置。

- 随包提供方（`ctx.skills.registerProvider`），不写盘、不起进程；核心没启动时技能照常可见，只是工具调用会失败。
- `skills/pixel-art/SKILL.md` 是唯一事实源：frontmatter 提供名称与描述，正文即加载内容。改它不需要重启 DSH（注册表每次加载重新读盘）。
- 补丁里的条目是 `@local/pas-mcp/skill`；改包名时 `package.json` 的 `name`、`exports` 与补丁要一起改。
- `apps/core/test/skill.test.ts` 把正文与工具契约、错误码表钉在一起：新增工具或改错误码而没更新技能，测试会失败。

## 文档与导出

- 核心**不持久化文档**：画作只在进程内存里，关闭核心或 `close_document` 后未导出的内容即丢失。
- 保留画面的唯一方式是 `export_png({ documentId, directory })`，`directory` 必填，通常是 Agent 的工作区。
- 磁盘上与本插件相关的文件只有两份：数据目录里的 `.pas-token` 与本目录的 `cordis.patch.yml`。

## 限制

- 核心只绑定回环地址；不带 token 的请求一律 401。
- 核心没启动时 DSH 仍能正常启动，插件按重连策略等待核心。
- 计划、任务与幂等表只在进程内有效，重启后清空。
- `import_png` 只接受本核心内存缓存里的资源 URI；导入外部 PNG 请用 Web 画布的上传按钮。
- 技能是写给 Agent 的操作手册，不代替 `get_capabilities`：限制值与工具契约仍以核心返回为准。

完整架构、工具契约与开发命令见仓库根目录的 [README](../README.md)。
