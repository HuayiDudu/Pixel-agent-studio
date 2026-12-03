# Pixel Agent Studio（PAS）

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.18-339933)](package.json)
[![DSH plugin](https://img.shields.io/badge/DSH-plugin-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)
[![MCP tools](https://img.shields.io/badge/MCP-21%20tools-6E56CF)](packages/protocol/src/tools.ts)

面向 AI Agent 的本机像素画工具：**无头内存内核 + MCP 工具面 + 可选 Web 画布 + DeepSeek Harness 插件**。Agent 用确定性命令画画，人在同一份文档上观察、接管、修改和撤销。

> **本版本不持久化文档**：画作只存在于核心进程的内存里，进程结束即丢失；保留画面的唯一方式是调用 `export_png` 并指定导出目录（通常是 Agent 的工作区）。

## 目录

- [能力](#能力)
- [快速开始](#快速开始)
- [安装为 DSH 插件](#安装为-dsh-插件)
- [内置技能](#内置技能)
- [输入输出与内存语义](#输入输出与内存语义)
- [安全边界](#安全边界)
- [已知限制](#已知限制)
- [开发](#开发)
- [贡献与许可](#贡献与许可)

## 能力

| 里程碑 | 状态 | 内容 |
| --- | --- | --- |
| M1—M2 | ✅ | 像素内核、命令服务、编辑权、幂等、撤销/重做、计划与步骤 |
| M3—M4 | ✅ | MCP 工具面（21 个工具）、PNG 投影、最小 Web 画布、PNG 导入/导出 |
| 技能 | ✅ | 随 bundle 提供 `pixel-art` 技能：绘画流程、像素画手艺与陷阱、错误码处置 |
| 内存化 | ✅ | 移除文档持久化；导出改为调用方指定目录 |

- **21 个 `mcp__pixel__*` 工具**：绘制、填充、选区、图层、调色板、语义节点、撤销/重做、计划、编辑权、观察、导入导出。
- **内置 `pixel-art` 技能**：随 bundle 注册进 DSH 技能目录，讲清绘画流程、像素画手艺与陷阱、错误码处置；正文在 `dsh-bundle/skills/pixel-art/SKILL.md`。
- **确定性**：整数像素算法 + 固定遍历顺序 + 双路 FNV-1a 哈希；同一命令序列得到同一像素哈希。
- **单写入者**：Agent 与用户交替编辑，编辑权租约保证不会并发写坏文档。
- **人在回路**：Web 画布与 Agent 共享同一内存文档，可随时接管、修改、撤销。
- **无后台磁盘写入**：磁盘上只有本地访问 token 与 DSH 连接配置。

## 快速开始

要求：**Node.js ≥ 24**（DSH 0.2.x 的要求；只跑核心时 ≥ 22.18 也可）、pnpm。

```bash
pnpm install    # 安装依赖，并生成 dsh-bundle 的本机连接配置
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

> `pnpm install` 的 `prepare` 会自动把当前 token/端口写进 `dsh-bundle/cordis.patch.yml`；`pnpm start` 会再同步一次，因此不会出现「核心与 DSH 插件 token 不一致」的 401。只想生成配置、不启动核心时用 `pnpm setup`。
>
> 如果从受限沙箱启动，平台配置目录可能不可写（`EPERM`）：改用 `pnpm start -- --data-dir ./.pas-data --port 38127`，该目录已被 gitignore，且只存放 token。

## 安装为 DSH 插件

`dsh-bundle/` 是一个标准的 DSH 组合包：`package.json` 声明 `dsh.bundle.patch`，补丁插入 `@deepseek-ai/dsh-mcp-client` 与内置技能提供方。仓库已打成 `dsh-plugin` 主题，供市场与目录检索。

**源码安装（当前可用）**

1. `pnpm install` 与 `pnpm start` 已让 `dsh-bundle/cordis.patch.yml` 的地址和 token 与核心一致。
2. 在 DSH 的 **Plugins → Add plugin** 选择本仓库的 `dsh-bundle/` 目录（或 `plugin_manager` 的 `install_bundle`，target 为该目录的绝对路径）。
3. 新会话里确认出现 21 个 `mcp__pixel__*` 工具；`pixel` 会同时作为 MCP 资源服务器出现，技能目录里应出现 `pixel-art`。
4. 之后每次只需 `pnpm start`（先启动核心；DSH 侧会自动重连，核心后启动也能恢复）。

**市场安装（待收录）**

已按 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 的格式准备条目，指向本仓库的 `dsh-bundle/` 子目录；收录后可在 dsh-market 的 **Plugins → Discover** 中搜索 `pixel art` / `pixel-art` 安装。收录前请使用上面的源码安装。

换端口或配置目录时，用同样的参数启动即可（补丁会自动同步，但**已运行的 DSH 需要重启**才会读取新配置）：

```bash
pnpm start -- --data-dir <数据目录> --port 38200
```

## 内置技能

`pixel-art` 技能随 bundle 注册进 DSH 技能目录，模型画像素画时按需加载，内容覆盖：插件事实、七步绘画流程、像素画手艺与工具陷阱、14 个错误码的处置。

- 正文是唯一事实源：`dsh-bundle/skills/pixel-art/SKILL.md`（frontmatter 提供名称与描述）。
- 注册方式：`dsh-bundle/skill/index.js` 用 `ctx.skills.registerProvider` 注册，不起进程、不写盘。
- 契约漂移由 `apps/core/test/skill.test.ts` 拦截：新增工具或改错误码而没更新技能，测试会失败。

## 输入输出与内存语义

**文档不落盘**。核心启动后没有任何项目/快照/日志目录；关闭核心、`close_document` 或进程崩溃都会丢失未导出的画面。

| 内容 | 位置 | 说明 |
| --- | --- | --- |
| 本地 token | `<dataDir>/.pas-token` | 首次启动生成，权限 `0600`；`PAS_TOKEN` 可临时覆盖 |
| DSH 连接配置 | `dsh-bundle/cordis.patch.yml` | 含 token，由 `pnpm install/setup/start` 覆盖；本地修改不要提交 |
| 导出的 PNG | **调用方指定的目录** | `export_png` 必填 `directory`；绝对路径原样使用，相对路径相对核心进程的 cwd |
| 导入的 PNG | 不落盘 | Web 上传的字节直接进内存；`import_png` 只接受本核心内存缓存里的资源 URI |
| 文档/图层/计划 | 仅进程内存 | 无快照、无日志、无恢复 |

- 配置优先级：命令行 > 环境变量 > 平台默认值；`--workspace` / `PAS_WORKSPACE` 仍是 `--data-dir` 的旧别名。
- 典型的 Agent 调用：`export_png({ documentId, directory: "<Agent 工作区绝对路径>" })`，返回 `resourceUri` 与字节数；文件以 `<documentId>-rev<revision>-<timestamp>.png` 命名，原子落盘。
- 导出目录由 Agent/用户决定，这是**明确授予的写盘能力**：请让 Agent 只写自己的工作区。
- 从旧版本升级：旧的 `projects/` 与 `exports/` 不再被读取，可以自行删除；需要保留的老画作请先导出。

## 安全边界

- 核心只绑定回环地址（`127.0.0.1` / `localhost` / `::1`），不提供远程访问。
- `/mcp` 与 `/api/*` 需要 Bearer token；Web 页面由服务端注入 token，用户不用手工复制。
- Web 页面使用 `X-PAS-Token` 自定义头，避免 token 出现在地址栏；静态文件路径做穿越防护。
- **`export_png` 的目录由调用方给出**：MCP 侧不限制到固定目录；建议只让 Agent 写自己的工作区。
- token 落在用户配置目录（`0600`）；连接配置里的 token 只存在于工作区，CI 会扫描并阻止误提交。

## 已知限制

| 事项 | 现状 | 理由 |
| --- | --- | --- |
| 文档持久化 | 无 | 按需求移除；关闭进程即丢失，靠 `export_png` 保留 |
| 计划/任务、幂等表 | 仅进程内 | 重启后清空 |
| 测试框架 | `node:test` 而非 Vitest | 部分沙箱禁止子进程管道，vite/esbuild `spawn` 即 EPERM |
| 模块解析 | 相对 import 带 `.ts` + `tools/ts-resolve.mjs` | Node 类型擦除不重写 `.js→.ts`，且拒绝 `node_modules` 下的 `.ts` |
| Web UI | 原生 HTML/JS，不用 React | 保持零构建；能力完整但样式是最小实现 |
| `import_png` | 只接受内存缓存里的资源 URI | Agent 不直接读本地文件；外部 PNG 走 Web 上传 |
| `cancel_task` | `rollback-current` 返回 `INVALID_ARGUMENT` | 当前提交是同步原子命令，没有可回滚的在途命令 |
| 浏览器渲染验证 | 未做自动化 | 本机无浏览器自动化；页面资源与 REST/MCP 已通过 HTTP 实测 |
| DSH 插件分发 | 仓库内 `dsh-bundle/` 子目录 | 未发布 npm 包；安装后仍需在仓库里跑 `pnpm setup`/`pnpm start` 生成本机 token 并启动核心 |

## 开发

`dev/`（开发文档、规格、脚本、演示与导出产物）只在本机维护，**不随仓库分发**：克隆后只有运行时与插件交付面。本机开发时：

```bash
pnpm check       # 依赖白名单 + 类型检查（依赖本地 dev/scripts）
pnpm test        # 全部单测（239 个，依赖本地 dev/scripts）
pnpm doctor      # 交付完整性自检（只依赖仓库内文件，CI 也会跑）
```

CI 只执行类型检查、`node --test` 与交付自检，不依赖 `dev/`。

## 贡献与许可

欢迎提 Issue 与 PR。两点约定：

- 运行时代码与插件交付面（`apps/`、`packages/`、`tools/start.ts`、`tools/setup.ts`、`tools/doctor.mjs`、`dsh-bundle/`）随仓库分发；开发文档、规格与开发脚本只在维护者本机保留，不随仓库分发。
- 工具契约以 `packages/protocol/src/tools.ts` 与 `packages/protocol/test/__snapshots__/tools.v1.json` 为准；改契约要同步快照、README 与内置技能。

本项目使用 [MIT License](LICENSE)。
