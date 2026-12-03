# Pixel Agent Studio（PAS）

[English](README.en.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.18-339933)](package.json)
[![DSH plugin](https://img.shields.io/badge/DSH-plugin-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)
[![MCP tools](https://img.shields.io/badge/MCP-21%20tools-6E56CF)](plugins/pas-mcp/package.json)

面向 AI Agent 的本机像素画工作室：**无头内存内核 + MCP 工具面 + 可选 Web 画布 + DeepSeek Harness 插件**。Agent 用确定性命令作画，人在同一份文档上观察、接管、修改和撤销。

> 画面只存在于核心进程的内存里，进程结束即丢失。保留作品的唯一方式是调用 `export_png` 并指定导出目录。

## 目录

- [特性](#特性)
- [快速开始](#快速开始)
- [安装为 DSH 插件](#安装为-dsh-插件)
- [内置技能](#内置技能)
- [数据与导出](#数据与导出)
- [安全边界](#安全边界)
- [已知限制](#已知限制)
- [贡献与许可](#贡献与许可)

## 特性

**21 个 `mcp__pixel__*` 工具**，覆盖从建画布到导出的完整流程：

| 类别 | 工具 |
| --- | --- |
| 能力与文档 | `get_capabilities`、`create_document`、`close_document` |
| 观察 | `get_observation`、`get_events` |
| 编辑权与计划 | `acquire_edit_control`、`release_edit_control`、`update_plan`、`cancel_task` |
| 绘画 | `draw`、`fill_region`、`set_selection`、`move_selection` |
| 结构 | `manage_layers`、`manage_palette`、`replace_colors`、`manage_semantic_nodes` |
| 历史与文件 | `undo`、`redo`、`import_png`、`export_png` |

**确定性**：整数像素运算、固定遍历顺序、双路 FNV-1a 哈希；同一命令序列得到同一像素结果。

**单写入者**：Agent 与用户交替编辑，编辑权租约保证不会并发写坏同一份文档。

**人在回路**：Web 画布与 Agent 共享同一内存文档，可随时接管、手改、撤销。

**内置技能**：`pixel-art` 技能随插件提供，Agent 装上就会画，不必先啃 21 个工具的参数表。

**无后台写盘**：磁盘上只有本地访问 token 与 DSH 连接配置，没有项目文件、缓存或日志。

## 快速开始

要求：**Node.js ≥ 22.18**（配合 DSH Desktop 建议 24）、pnpm。

```bash
pnpm install    # 安装依赖，并生成插件的本机连接配置
pnpm start      # 启动核心：MCP + Web 画布
```

启动日志会打印：

```
MCP:     http://127.0.0.1:38127/mcp
Web:     http://127.0.0.1:38127/?token=…
凭据文件: %LOCALAPPDATA%\PixelAgentStudio\.pas-token
文档:     仅内存，不落盘；用 export_png(directory) 导出 PNG
```

打开 Web 地址即可看到画布（每次启动自动新建 64×64；浏览器关闭不影响核心）。

- 只想生成连接配置、不启动核心：`pnpm setup`。
- 换端口或数据目录：`pnpm start -- --port 38200 --data-dir <目录>`，插件侧会自动同步，**已运行的 DSH 需要重启**才会读取新配置。
- 平台配置目录不可写时（例如受限沙箱），改指向工作区内目录：`pnpm start -- --data-dir ./.pas-data`。

## 安装为 DSH 插件

`plugins/pas-mcp/` 是标准的 DSH 组合包：`package.json` 声明 `dsh.bundle.patch`，补丁插入 MCP 客户端与内置技能提供方。

1. `pnpm install` 与 `pnpm start` 已让 `plugins/pas-mcp/cordis.patch.yml` 的地址和 token 与核心一致。
2. 在 DSH 的 **Plugins → Add plugin** 选择本仓库的 `plugins/pas-mcp/` 目录（或 `plugin_manager` 的 `install_bundle`，target 为该目录的绝对路径）。
3. 新会话里确认出现 21 个 `mcp__pixel__*` 工具；`pixel` 会同时作为 MCP 资源服务器出现，技能目录里应出现 `pixel-art`。
4. 之后每次只需 `pnpm start`；核心后启动也能自动重连。

**市场安装**：已按 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 的条目格式登记，指向本仓库的 `plugins/pas-mcp/` 子目录。收录后可在 dsh-market 的 **Plugins → Discover** 搜索 `pixel art` 安装；收录前请使用上面的源码安装。

## 内置技能

`pixel-art` 技能讲四件事：这个插件是什么、七步绘画流程、像素画手艺与工具陷阱、14 个错误码的处置。它随插件注册进 DSH 技能目录，模型画像素画时按需加载，也可以手动 `/pixel-art` 调用。

正文在 [`plugins/pas-mcp/skills/pixel-art/SKILL.md`](plugins/pas-mcp/skills/pixel-art/SKILL.md)。

## 数据与导出

| 内容 | 位置 | 说明 |
| --- | --- | --- |
| 本地 token | `<dataDir>/.pas-token` | 首次启动生成，权限 `0600`；`PAS_TOKEN` 可临时覆盖 |
| DSH 连接配置 | `plugins/pas-mcp/cordis.patch.yml` | 含 token，由 `pnpm install/setup/start` 覆盖；本地修改不要提交 |
| 导出的 PNG | **调用方指定的目录** | `export_png` 必填 `directory`；绝对路径原样使用，相对路径相对核心进程的 cwd |
| 导入的 PNG | 不落盘 | Web 上传的字节直接进内存；`import_png` 只接受本核心内存缓存里的资源 URI |
| 文档/图层/计划 | 仅进程内存 | 无快照、无日志、无恢复 |

- 典型调用：`export_png({ documentId, directory: "<Agent 工作区绝对路径>" })`，返回 `resourceUri` 与字节数；文件以 `<documentId>-rev<revision>-<时间戳>.png` 命名，原子落盘。
- 导出目录由 Agent 或用户决定，这是**明确授予的写盘能力**：建议只让 Agent 写自己的工作区。
- 需要逐层素材时，用观察接口按图层单独取图（`get_observation` 的 `layerIds`），每层一张带 alpha 的 PNG。

## 安全边界

- 核心只绑定回环地址（`127.0.0.1` / `localhost` / `::1`），不提供远程访问。
- `/mcp` 与 `/api/*` 需要 Bearer token；Web 页面由服务端注入 token，用户不用手工复制。
- Web 页面使用 `X-PAS-Token` 自定义头，避免 token 出现在地址栏；静态文件路径做穿越防护。
- token 落在用户配置目录（`0600`）；连接配置里的 token 只存在于工作区，仓库侧有扫描拦截误提交。

## 已知限制

| 事项 | 现状 | 说明 |
| --- | --- | --- |
| 文档持久化 | 无 | 关闭进程即丢失，靠 `export_png` 保留 |
| 计划/任务、幂等表 | 仅进程内 | 重启后清空 |
| `import_png` | 只接受内存缓存里的资源 URI | 外部 PNG 请走 Web 上传 |
| `cancel_task` | `rollback-current` 返回 `INVALID_ARGUMENT` | 提交是同步原子命令，没有可回滚的在途命令 |
| 插件分发 | 从仓库目录安装 | 未发布 npm 包；安装后仍需本机 `pnpm setup` 与 `pnpm start` |

## 贡献与许可

欢迎提 Issue 与 PR。改工具契约时，请同步更新 README、内置技能与工具快照。

本项目使用 [MIT License](LICENSE)。
