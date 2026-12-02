# Pixel Agent Studio（PAS）

面向 AI Agent 的本地像素画工具：**无头内核 + MCP 工具面 + 可选 Web 画布**。Agent 用确定性命令画画，人在同一份文档上观察、接管、修改和撤销。

需求与设计依据见 `docs/`；工程现状见下表与 `specs/`。

## 当前状态

| 里程碑 | 状态 | 交付物 |
| --- | --- | --- |
| M0 契约与骨架 | ✅ | workspace、依赖白名单、domain 类型、23 个工具 JSON Schema 快照、14 个错误码 |
| M0.5 分层契约 | ✅ | `@pas/application` 契约（命令信封/结果、租约、计划、端口）、`limits.ts` 单一事实源 |
| M1 像素内核 | ✅ | RGBA8 图层、画笔/橡皮/直线/矩形/椭圆/填充/选区/选区移动、整数合成、逆补丁原子性 |
| M2 状态与恢复 | ✅ | 命令队列、revision、幂等、编辑权（D1/D2/D3）、撤销/重做、`@pas/persistence` 原子快照 + 日志 + 崩溃恢复 |
| M2.5 计划与步骤 | ✅ | 计划/任务、`cancel_task` 中止语义、步骤级撤销/重做、日志压缩 |
| M3 MCP 与观察 | ✅ | `@pas/mcp-server`（tools/list、tools/call、resources/read）、`@pas/projection`（PNG 编解码、多尺度视图、感知树） |
| M4 最小 Web 画布 | ✅ | `@pas/web` 静态画布（无构建）：绘制、图层、调色板、接管/交还、保存、计划、时间线、PNG 导入（同尺寸/裁剪/整数倍）与导出到指定目录 |
| M5 宿主与系统验收 | ⬜ | Harness 兼容矩阵、性能实测、故障注入、发布评审 |

**已在本机 DSH 实测**：Agent 通过 `mcp__pixel__*` 画出一幅 64×64 夜景小屋，`get_observation` 返回 1× 与 8× PNG（会话内可见），`export_png` → `resources/read` 取回，`save_document` 落盘 rev 6。验收追踪见 [`specs/AC-matrix.md`](specs/AC-matrix.md)。

## 目录结构

```
packages/
  domain/        纯值对象与规则：像素规范、Bounds、图层、文档、选区、调色板、语义节点、限制常量、错误码
  kernel/        像素算法：几何掩码、填充、合成、最近邻缩放、逆补丁、哈希
  application/   用例与状态：命令服务、编辑权、幂等、历史、计划、命令处理器、端口
  persistence/   A1 适配器：manifest/snapshots/journal、原子写、崩溃恢复
  projection/    A2 适配器：PNG 编解码、多尺度视图与缓存、感知树、区域统计
  protocol/      MCP 契约：工具 Schema（zod → JSON Schema）、错误归一化、资源 URI、协议版本
  mcp-server/    L1 边界：MCP 工具面、观察组合、Streamable HTTP
apps/
  core/          组合根：配置、项目生命周期、MCP 端点、本地 REST、静态页面
  web/           最小 Web 画布（static，无构建步骤）
dsh-bundle/      只做配置的 DSH bundle：把核心作为 MCP 服务器接进 Harness
specs/           依赖规则、职责与错误归属、M2/M3+M4 实现记录、AC 追踪表
tools/           工程脚本：依赖检查、测试入口、演示、MCP 冒烟
docs/            原始需求与设计文档
```

依赖方向：`web/core → mcp-server → application → kernel → domain`，`projection/persistence` 是适配器，`protocol` 只被边界引用。`tools/check-deps.mjs` 用白名单强制。

## 命令

常规环境：

```bash
pnpm install
pnpm check          # 依赖白名单 + 类型检查
pnpm test           # 全部单测（238 个）
```

本机沙箱（当前工作区就是这种环境）：

```bash
node tools/check-deps.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node tools/run-tests.mjs

# 启动核心（MCP + Web 画布）
node --import ./tools/ts-resolve.mjs apps/core/src/main.ts --workspace . --port 38127
# → 打开日志里的 http://127.0.0.1:38127/?token=…

# MCP over HTTP 冒烟（独立传输，不依赖 DSH）
PAS_URL=http://127.0.0.1:38127/mcp PAS_TOKEN=$(cat .pas-token) node tools/smoke-mcp-http.mjs

# 两个不启动服务的演示
node --import ./tools/ts-resolve.mjs tools/demo-scene.ts   # M1：16×16 夜景
node --import ./tools/ts-resolve.mjs tools/demo-m2.ts      # M2：绘制→撤销→崩溃恢复
```

## 接入 DeepSeek Harness

1. 启动核心（见上），token 会写入仓库根的 `.pas-token`。
2. `dsh-bundle/` 里 `cordis.patch.yml` 的 `Authorization` 必须与 `.pas-token` 一致。
3. 用插件管理器安装这个本地目录（**Plugins** > **Add plugin**，或 `plugin_manager install_bundle`）。
4. 新会话里会出现 23 个 `mcp__pixel__*` 工具，`pixel` 同时作为 MCP 资源服务器出现。

## 契约速览

- **写命令信封**：`documentId` + `operationId` + `baseRevision`；actor 由连接身份决定。
- **结果**：`{ ok, documentId, operationId, committed, baseRevision?, revision?, changedBounds?, error? }`；`ok` 与 `committed` 正交。
- **错误码（14 个）**：`INVALID_ARGUMENT`、`DOCUMENT_NOT_FOUND`、`REVISION_CONFLICT`、`LEASE_HELD`、`LEASE_LOST`、`IDEMPOTENT_MISMATCH`、`EVENT_GAP`、`LIMIT_EXCEEDED`、`COMMAND_CANCELLED`、`SNAPSHOT_UNAVAILABLE`、`VISUAL_UNSUPPORTED`、`STORAGE_WRITE_FAILED`、`RECOVERY_REQUIRED`、`INTERNAL_ERROR`。
- **像素规范**：`0xRRGGBBAA`，与平台字节序无关；坐标整数；图层透明度 0—255；图层数组从底到顶。
- **资源 URI**：`pixel-art://documents/{id}/revisions/{rev}/(views|exports)/{key}`，拒绝 `file://` 与目录遍历。
- **容量**：1—512 像素、≤16 图层、≤256 调色板条目、笔尖 1—16、观察最多 3 个尺度。

## 关键实现约定

1. **唯一写入入口**：`DocumentService.submit(command, envelope, actor)`，同文档串行，`revision` 只在这里递增。
2. **一切写入先算逆补丁**：几何算法只产出掩码，写入走 `withRegionPatch` 单一路径；失败原样回滚，像素未变不产生版本。
3. **选区即裁剪**：`可写区域 = 画布 ∩ 选区`，所有绘画命令共享。
4. **整数合成**：定点运算，Node / 浏览器 / PNG 导出逐位一致。
5. **确定性**：整数几何 + 固定遍历顺序 + 双路 FNV-1a 哈希；PNG 编码固定 filter 0。
6. **单一事实源**：容量数字只在 `domain/limits.ts`；协议层只判结构，业务容量由应用层返回 `LIMIT_EXCEEDED`。
7. **错误归属**：一个码只有一个产生层，其余层原样转发（[specs/responsibility-and-errors.md](specs/responsibility-and-errors.md)）。
8. **恢复不猜测**：日志不连续、引用不存在的图层、快照损坏 → `RECOVERY_REQUIRED`。
9. **MCP 失败不带 structuredContent**：`outputSchema` 是 strict 的，错误语义放在 content 的 `MachineError` JSON 里。

## 已知偏差与限制

| 事项 | 现状 | 理由 |
| --- | --- | --- |
| 测试框架 | `node:test` 而非文档里的 Vitest | 本机沙箱禁止子进程管道，vite/esbuild `spawn` 即 EPERM |
| 模块解析 | 相对 import 带 `.ts` + `tools/ts-resolve.mjs` | Node 类型擦除不重写 `.js→.ts`，且拒绝 `node_modules` 下的 `.ts` |
| pnpm 布局 | `tools/local-flatten.mjs` 摊平 | 本机 Node 无法通过 pnpm 的 junction 解析依赖 |
| Web UI | 原生 HTML/JS，不用 React | 本机起不了打包器；UI 逻辑与框架无关，后续可迁移 |
| `import_png` | 只接受受管资源 URI（views/exports），外部 PNG 走 Web 上传 | Agent 不直接读本地文件是有意的安全边界 |
| `export_png` 目标目录 | MCP 固定写项目 `exports/`；指定目录只在 Web/REST 提供 | agent 不获得任意写盘能力；用户操作不受此限 |
| 计划/任务、幂等表 | 不持久化 | 重启后计划清空；跨重启幂等需要把表写进日志（M5） |
| 浏览器渲染验证 | 未做 | 本机无浏览器自动化；页面与 REST/MCP 已通过 HTTP 实测 |
| token | 写在 bundle 配置里 | 换 token 需同步 `.pas-token` 与 bundle；后续改为环境变量/凭据服务 |

## 下一步（M5）

1. `import_png`：上传通道 + `fit: error | scale-nearest | crop`。
2. 把幂等表与计划写入日志，实现跨重启幂等与计划恢复。
3. 性能基准：三组容量（64×64/4 层、256×256/8 层、512×512/16 层）的编辑 P95、UI 推送、双尺度快照。
4. 故障注入：进程级崩溃、磁盘满、快照编码失败。
5. Harness 兼容矩阵：视觉模型与纯文本模型各跑一次端到端；记录实际版本与限制。
