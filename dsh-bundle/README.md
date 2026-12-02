# Pixel Agent Studio · DSH bundle

把本地 **Pixel Agent Studio** 核心接到 DeepSeek Harness。这个目录是一个只做配置的 DSH bundle：它插入一个 `@deepseek-ai/dsh-mcp-client` 条目，把 21 个 `mcp__pixel__*` 工具接进 Agent。

## 安装

```bash
# 在仓库根目录
pnpm install
pnpm start     # 同步 token/端口后启动核心；日志会打印 MCP 地址与 Web 画布
```

然后在 DSH 里 **Plugins → Add plugin** 选择本目录（或 `plugin_manager install_bundle`，target 为 `dsh-bundle` 的绝对路径）。装好后新会话应出现 `mcp__pixel__*` 工具；`pixel` 也会作为 MCP 资源服务器出现。

> `cordis.patch.yml` 含本机 Bearer token，**不会**提交到版本库。换端口或配置目录后重新运行 `pnpm start`（或 `pnpm setup`），再重启 DSH 即可。

## 文档与导出

- 核心**不持久化文档**：画作只在进程内存里，关闭核心或 `close_document` 后未导出的内容即丢失。
- 保留画面的唯一方式是 `export_png({ documentId, directory })`：`directory` 必填，通常是 Agent 的工作区。绝对路径原样使用，相对路径相对核心进程的 cwd。
- 磁盘上只有一份本地访问 token：`<dataDir>/.pas-token`（默认平台配置目录）。

## 行为与限制

- 核心只绑定回环地址；不带 token 的请求一律 401。
- 核心没启动时 DSH 仍能正常启动，插件会按重连策略等待核心。
- 计划、任务与幂等表只在进程内有效，重启后清空。
- `import_png` 只接受本核心内存缓存里的资源 URI；导入外部 PNG 请用 Web 画布的上传按钮。

完整架构、契约与开发命令见仓库根目录的 [README](../README.md)。
