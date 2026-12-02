# Pixel Agent Studio · DSH bundle

把本地 **Pixel Agent Studio** 核心接到 DeepSeek Harness。这个目录是一个只做配置的 DSH bundle：它插入一个 `@deepseek-ai/dsh-mcp-client` 条目，把 23 个 `mcp__pixel__*` 工具接进 Agent。

## 安装

```bash
# 在仓库根目录
pnpm install
pnpm setup     # 读出 token/端口，生成含凭据的 cordis.patch.yml（已在 .gitignore）
pnpm start     # 启动核心；日志会打印 MCP 地址、Web 画布与数据目录
```

然后在 DSH 里 **Plugins → Add plugin** 选择本目录（或 `plugin_manager install_bundle`，target 为 `dsh-bundle` 的绝对路径）。装好后新会话应出现 `mcp__pixel__*` 工具；`pixel` 也会作为 MCP 资源服务器出现。

> `cordis.patch.yml` 含本机 Bearer token，**不会**提交到版本库。换端口或数据目录后重新运行 `pnpm setup`，再重启 DSH 即可。

## 数据位置

| 内容 | 位置 |
| --- | --- |
| 文档快照与日志 | `<dataDir>/projects/<projectId>/` |
| MCP / Web 导出的 PNG | `<dataDir>/exports/<projectId>/` |
| 本地 token | `<dataDir>/.pas-token` |

`<dataDir>` 默认是平台数据目录（Windows 为 `%LOCALAPPDATA%\PixelAgentStudio`），启动日志会打印实际路径；可用 `pnpm start -- --data-dir <dir>` 覆盖。

## 行为与限制

- 核心只绑定回环地址；不带 token 的请求一律 401。
- 核心没启动时 DSH 仍能正常启动，插件会按重连策略等待核心。
- 计划、任务与幂等表只在进程内有效，重启后清空（已记在仓库 README 的「已知限制」）。
- `import_png` 只接受本核心生成的资源 URI；导入外部 PNG 请用 Web 画布的上传按钮。

完整架构、契约与开发命令见仓库根目录的 [README](../README.md)。
