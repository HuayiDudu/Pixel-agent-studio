# Pixel Agent Studio（PAS）

面向 AI Agent 的本地像素画工具：**无头内存内核 + MCP 工具面 + 可选 Web 画布 + DeepSeek Harness 插件**。Agent 用确定性命令画画，人在同一份文档上观察、接管、修改和撤销。

> A local pixel-art studio for DSH agents: 21 deterministic MCP tools, PNG observations, a minimal web canvas, and a ready-to-install DeepSeek Harness bundle.
>
> **本版本不持久化文档**：画作只存在于核心进程的内存里，进程结束即丢失；保留画面的唯一方式是调用 `export_png` 并指定导出目录（通常是 Agent 的工作区）。

## 能力

| 里程碑 | 状态 | 内容 |
| --- | --- | --- |
| M1—M2 | ✅ | 像素内核、命令服务、编辑权、幂等、撤销/重做、计划与步骤 |
| M3—M4 | ✅ | MCP 工具面（21 个工具）、PNG 投影、最小 Web 画布、PNG 导入/导出 |
| 内存化 | ✅ | 移除文档持久化；导出改为调用方指定目录 |

- **21 个 `mcp__pixel__*` 工具**：绘制、填充、选区、图层、调色板、语义节点、撤销/重做、计划、编辑权、观察、导入导出。
- **确定性**：整数像素算法 + 固定遍历顺序 + 双路 FNV-1a 哈希；同一命令序列得到同一像素哈希。
- **单写入者**：Agent 与用户交替编辑，编辑权租约保证不会并发写坏文档。
- **人在回路**：Web 画布与 Agent 共享同一内存文档，可随时接管、修改、撤销。
- **无后台磁盘写入**：磁盘上只有一份本地访问 token。

## 快速开始

要求：**Node.js ≥ 24**（DSH 0.2.x 的要求；只跑核心时 ≥ 22.18 也可）、pnpm。

```bash
pnpm install
pnpm start      # 先同步 dsh-bundle 连接配置，再启动核心：MCP + Web 画布
```

启动日志会打印：

```
MCP:     http://127.0.0.1:38127/mcp
Web:     http://127.0.0.1:38127/?token=…
凭据文件: %LOCALAPPDATA%\PixelAgentStudio\.pas-token
文档:     仅内存，不落盘；用 export_png(directory) 导出 PNG
```

打开 Web 地址即可看到画布（每次启动自动新建 64×64；浏览器关闭不影响核心）。

> `pnpm start` 会把当前 token/端口写进 `dsh-bundle/cordis.patch.yml`（已被 gitignore），所以不会出现「核心与 DSH 插件 token 不一致」的 401。只想生成配置、不启动核心时用 `pnpm setup`。
>
> 如果从受限沙箱启动，平台配置目录可能不可写（`EPERM`）：改用 `pnpm start -- --data-dir ./.pas-data`，该目录已被 gitignore，且只存放 token。

### 接入 DeepSeek Harness

1. `pnpm start` 已让 `dsh-bundle/cordis.patch.yml` 里的地址和 token 与核心一致。
2. 在 DSH 的 **Plugins → Add plugin** 选择本仓库的 `dsh-bundle/` 目录（或 `plugin_manager` 的 `install_bundle`，target 为该目录的绝对路径）。
3. 新会话里确认出现 21 个 `mcp__pixel__*` 工具；`pixel` 会同时作为 MCP 资源服务器出现。
4. 之后每次只需 `pnpm start`（先启动核心，DSH 侧会自动重连；核心后启动也能恢复）。

换端口或配置目录时，用同样的参数启动即可（补丁会自动同步，但**已运行的 DSH 需要重启**才会读取新配置）：

```bash
pnpm start -- --data-dir D:\pas-config --port 38200
```

## 输入输出与内存语义

**文档不落盘**。核心启动后没有任何项目/快照/日志目录；关闭核心、`close_document` 或进程崩溃都会丢失未导出的画面。

| 内容 | 位置 | 说明 |
| --- | --- | --- |
| 本地 token | `<dataDir>/.pas-token` | 唯一的磁盘文件；首次启动生成，权限 `0600`；`PAS_TOKEN` 可临时覆盖 |
| 导出的 PNG | **调用方指定的目录** | `export_png` 必填 `directory`；绝对路径原样使用，相对路径相对核心进程的 cwd |
| 导入的 PNG | 不落盘 | Web 上传的字节直接进内存；`import_png` 只接受本核心内存缓存里的资源 URI |
| 文档/图层/计划 | 仅进程内存 | 无快照、无日志、无恢复 |

- 配置优先级：命令行 > 环境变量 > 平台默认值；`--workspace` / `PAS_WORKSPACE` 仍是 `--data-dir` 的旧别名。
- 典型的 Agent 调用：`export_png({ documentId, directory: "<Agent 工作区绝对路径>" })`，返回 `resourceUri` 与字节数；文件以 `<documentId>-rev<revision>-<timestamp>.png` 命名，原子落盘。
- 导出目录由 Agent/用户决定，这是**明确授予的写盘能力**：请让 Agent 只写自己的工作区。
- 从旧版本升级：旧的 `projects/` 与 `exports/` 不再被读取，可以自行删除；需要保留的老画作请先导出。

## 目录结构

```
packages/
  domain/        纯值对象与规则：像素、Bounds、图层、文档、选区、调色板、语义节点、限制、错误码
  kernel/        像素算法：几何掩码、填充、合成、最近邻缩放、逆补丁、哈希
  application/   用例与状态：命令服务、编辑权、幂等、历史、计划、命令处理器、端口
  projection/    A2 适配器：PNG 编解码、多尺度视图与缓存、感知树、区域统计
  protocol/      MCP 契约：工具 Schema（zod → JSON Schema）、错误归一化、资源 URI、协议版本
  mcp-server/    L1 边界：MCP 工具面、观察组合、Streamable HTTP
apps/
  core/          组合根：配置与凭据、内存文档管理、MCP 端点、本地 REST、静态页面
  web/           最小 Web 画布（原生 HTML/JS，无构建步骤）
dsh-bundle/      只做配置的 DSH bundle：把核心作为 MCP 服务器接进 Harness
specs/           依赖规则、职责与错误归属、历史实现记录、AC 追踪表
tools/           工程脚本：依赖检查、测试入口、setup、演示、MCP 冒烟
docs/            原始需求与设计文档
```

依赖方向：`web/core → mcp-server → application → kernel → domain`，`projection` 是适配器，`protocol` 只被边界引用。`tools/check-deps.mjs` 用白名单强制。

## MCP 工具面（21 个）

| 类别 | 工具 |
| --- | --- |
| 会话 | `get_capabilities`、`create_document`、`close_document` |
| 观察与导出 | `get_observation`、`get_events`、`export_png`、`import_png` |
| 编辑权 | `acquire_edit_control`、`release_edit_control` |
| 绘制 | `draw`、`fill_region`、`set_selection`、`move_selection`、`replace_colors` |
| 结构 | `manage_layers`、`manage_palette`、`manage_semantic_nodes` |
| 历史与计划 | `undo`、`redo`、`update_plan`、`cancel_task` |

契约要点：

- **写命令信封**：`documentId` + `operationId` + `baseRevision`；actor 由连接身份决定，payload 不能伪造。
- **结果**：`{ ok, committed, revision?, changedBounds?, error? }`；`ok` 与 `committed` 正交。
- **错误码（14 个）**：`INVALID_ARGUMENT`、`DOCUMENT_NOT_FOUND`、`REVISION_CONFLICT`、`LEASE_HELD`、`LEASE_LOST`、`IDEMPOTENT_MISMATCH`、`EVENT_GAP`、`LIMIT_EXCEEDED`、`COMMAND_CANCELLED`、`SNAPSHOT_UNAVAILABLE`、`VISUAL_UNSUPPORTED`、`STORAGE_WRITE_FAILED`、`RECOVERY_REQUIRED`、`INTERNAL_ERROR`。
- **像素规范**：`0xRRGGBBAA`，与平台字节序无关；坐标整数；图层透明度 0—255；图层数组从底到顶。
- **容量**：1—512 像素、≤16 图层、≤256 调色板条目、笔尖 1—16、观察最多 3 个尺度。
- **导出**：`export_png` 必填 `directory`；输出固定为 `{documentId, revision, resourceUri, bytes}`。
- 详细字段与 JSON Schema 见 [`specs/mcp-tools-and-contracts.md`](specs/mcp-tools-and-contracts.md)，逐工具说明见 [`specs/MCP工具详解.md`](specs/MCP工具详解.md)（历史文档，含已删除的 `open_document`/`save_document`）。

## 开发

```bash
pnpm check                 # 依赖白名单 + 类型检查
pnpm test                  # 全部单测（234 个）
pnpm test:snapshot         # 更新工具 JSON Schema 快照
pnpm demo                  # M1：16×16 夜景
pnpm demo:m2               # M2：绘制 → 撤销（纯内存）
pnpm smoke:mcp             # 对运行中的核心做真实 HTTP 冒烟
```

`pnpm smoke:mcp` 需要：

```bash
PAS_URL=http://127.0.0.1:38127/mcp \
PAS_TOKEN=$(cat <dataDir>/.pas-token) \
PAS_EXPORT_DIR=<你的工作区>/pas-smoke \
node tools/smoke-mcp-http.mjs
```

本机沙箱（无法执行 pnpm 子进程时）可直接用：

```bash
node tools/check-deps.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node tools/run-tests.mjs
node --import ./tools/ts-resolve.mjs tools/start.ts --data-dir ./.pas-data
```

## 安全边界

- 核心只绑定回环地址（`127.0.0.1` / `localhost` / `::1`），不提供远程访问。
- `/mcp` 与 `/api/*` 需要 Bearer token；Web 页面由服务端注入 token，用户不用手工复制。
- Web 页面使用 `X-PAS-Token` 自定义头，避免 token 出现在地址栏；静态文件路径做穿越防护。
- **`export_png` 的目录由调用方给出**：这是本轮需求明确授予的写盘能力，MCP 侧不再限制到固定目录；建议只让 Agent 写自己的工作区。
- token 落在用户配置目录（`0600`），仓库里没有任何凭据。

## 已知限制

| 事项 | 现状 | 理由 |
| --- | --- | --- |
| 文档持久化 | 无 | 按需求移除；关闭进程即丢失，靠 `export_png` 保留 |
| 计划/任务、幂等表 | 仅进程内 | 重启后清空 |
| 测试框架 | `node:test` 而非 Vitest | 部分沙箱禁止子进程管道，vite/esbuild `spawn` 即 EPERM |
| 模块解析 | 相对 import 带 `.ts` + `tools/ts-resolve.mjs` | Node 类型擦除不重写 `.js→.ts`，且拒绝 `node_modules` 下的 `.ts` |
| pnpm 布局 | 本机用 `tools/local-flatten.mjs` 摊平 | 本机 Node 无法通过 pnpm junction 解析依赖；正常开发机不需要 |
| Web UI | 原生 HTML/JS，不用 React | 保持零构建；能力完整但样式是最小实现 |
| `import_png` | 只接受内存缓存里的资源 URI | Agent 不直接读本地文件；外部 PNG 走 Web 上传 |
| 浏览器渲染验证 | 未做自动化 | 本机无浏览器自动化；页面资源与 REST/MCP 已通过 HTTP 实测 |
| DSH 插件安装 | 本地目录 bundle | 未发布 npm 包；token 由 `pnpm start` / `pnpm setup` 生成本地补丁 |

## License

[MIT](LICENSE)
