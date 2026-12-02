# M3 / M4 实现记录：MCP 边界、观察投影与最小 Web 画布

> **2026-12 变更**：文档持久化已移除（`packages/persistence` 删除，`open_document`/`save_document` 下线）。文档只在进程内存；`export_png` 必须给 `directory`，PNG 写到调用方（通常是 Agent 的工作区）。下文保留当时的实现记录，涉及持久化/项目目录的段落仅作历史参考。

本文记录 L1（MCP 传输）、A2（投影）与 M4（最小 Web UI）的落地方式、关键取舍与已知缺口。契约事实见 [mcp-tools-and-contracts.md](mcp-tools-and-contracts.md)，M2 状态见 [m2-state-and-recovery.md](m2-state-and-recovery.md)。

## 1. 代码落点

| 层 | 包 | 关键文件 |
| --- | --- | --- |
| A2 投影 | `@pas/projection` | `png.ts`（PNG 编解码）、`view.ts`（多尺度视图 + 缓存）、`tree.ts`（感知树）、`stats.ts`（区域统计） |
| L1 MCP | `@pas/mcp-server` | `server.ts`（tools/list、tools/call、resources/read、Streamable HTTP）、`dispatch.ts`（工具 → 用例）、`observation.ts`（三类投影组合） |
| 组合根 | `@pas/core` | `config.ts`、`documents.ts`（内存文档与导出）、`http.ts`、`main.ts` |
| 最小 Web UI | `@pas/web` | `public/index.html`、`public/app.js`、`public/style.css`（无构建步骤） |
| DSH 接线 | `dsh-bundle/` | 只做配置的 bundle：插入 `@deepseek-ai/dsh-mcp-client` |

## 2. MCP 边界

- 工具清单直接使用 `packages/protocol` 的**冻结 JSON Schema**，不让 SDK 从 zod 重新生成，避免运行时契约与已评审快照漂移。
- 传输用 SDK 的 `StreamableHTTPServerTransport`，**无状态模式**（每个请求新建 `Server`），事件靠 `get_events` 轮询（与开发文档 §7.3 一致，不假设宿主支持资源订阅）。
- **视图缓存必须跨请求共享**：`createMcpRuntime` 在处理器创建时构造一次 `ObservationService`，否则 `resources/read` 读不到上一次观察的图（这是实现时踩到并修掉的缺陷）。
- 错误结果**不带 `structuredContent`**：`outputSchema` 是 strict 的，错误对象不符合成功形状，客户端会因 schema 校验失败看不到错误文本。错误语义放在 `content` 的 `MachineError` JSON 里，`isError: true`。
- `actor` 由连接身份决定（`{kind:'agent', id:'mcp-agent'}`），payload 里出现同名键不会被采纳。

## 3. 观察投影

`get_observation` 一次返回三类投影，共享 `documentId + revision`：

| 投影 | 内容 | 约束 |
| --- | --- | --- |
| 结构 | `tree.roots = ["editor","scene"]`、文档/图层/选区/调色板/租约节点 | 只表达已知事实；命名对象只来自显式创建 |
| 图像 | `scales` 默认 `[1,"fit"]`，最多 3 个；`fit` = 长边 ≤512 的最大整数倍 | 最近邻；同一 revision + 同选项 → 同一字节 |
| 诊断 | `diagnostics: MachineError[]` | 图没生成出来就如实报告 |

- 图片以 MCP `image/png` 内容块内联；超出 `MAX_INLINE_IMAGE_BYTES` 或 `inlineImages=false` 时只给 `resourceUri` 并在 `views[].inlineOmitted` 说明原因。
- `resources/read` 只接受 `pixel-art://documents/{id}/revisions/{rev}/(views|exports)/{key}`；缓存里没有该版本 → `SNAPSHOT_UNAVAILABLE`，不猜测重建。
- 导出与观察共用同一份 1× 缓存：`export_png` 返回 URI，随后 `resources/read` 拿到的字节与观察一致；落盘是可选钩子（`<dataDir>/exports/<projectId>/`）。

## 4. 最小 Web 画布（M4）

- 纯静态 HTML/JS/CSS，由核心的 `GET /` 直接提供，**不需要 vite/esbuild**（本机沙箱起不了打包器）。
- 页面能做的事：查看画布（1× PNG + `image-rendering: pixelated` 放大）、画笔/橡皮/直线/矩形/椭圆/填充、笔尖与描边模式、取色、图层增删选显隐、调色板选色、接管/交还编辑权、保存、计划步骤、事件时间线、每 1.5s 检测 Agent 改动并刷新。
- 认证：核心把 token 注入 `index.html` 的 `window.__PAS_TOKEN__`（占位符是 `__PAS_TOKEN_VALUE__`，避免误替换变量名），页面用 `Authorization: Bearer` 调 `/api/*`；URL 里的 token 只用于首次打开页面。
- UI 不维护权威状态：每次提交后按返回的 revision 重新拉状态与 PNG；检测到 Agent 改动时只做全量刷新，不重放本地未提交输入。

## 4.5 PNG 导入

- 应用层内部命令 `import_pixels`：输入 `base64(RGBA8)` + 尺寸 + `fit: error | scale-nearest | crop` + `asNewLayer`，负责尺寸校验与重采样（只接受整数倍，不引入插值）。
- MCP `import_png`：L1 用 A2 解码受管资源（views/exports URI）为 RGBA，再调用 `import_pixels`；资源不在缓存里返回 `SNAPSHOT_UNAVAILABLE`。
- Web 上传：`POST /api/documents/{id}/import`（body 为原始 PNG 字节），解码后作为新图层导入。
- 导入的像素只作为像素存在，不产生任何物体命名（符合 DEC-07）。

## 4.6 导出与导入

- **导出必须给目录**：Web 面板填目录 → `POST /api/documents/{id}/export {directory}`；相对路径相对核心进程 cwd，绝对路径直接使用，目录不存在会自动创建，文件名带文档 ID、版本与时间戳。留空返回 `INVALID_ARGUMENT`。
- **MCP `export_png` 同样必填 `directory`**：PNG 写到调用方指定目录（通常是 Agent 的工作区）。这是需求明确授予的写盘能力；§7 里"agent 不获得任意写盘能力"的旧边界已废止。
- **导入策略**：`POST /api/documents/{id}/import?fit=error|crop|scale-nearest`；Web 面板可选「同尺寸 / 裁剪 / 整数倍放大」，默认 `error`（不猜意图）。导入后是一个普通图层，可继续绘制、撤销。
- **不再有项目目录/持久化**：文档只在内存；升级前"每文档独立项目目录、manifest 互相覆盖"的问题随持久化一起消失。

## 5. 接入 DeepSeek Harness

`dsh-bundle/` 是**只做配置**的 bundle。仓库只提交模板 `cordis.patch.yml.example`，`pnpm start` / `pnpm setup` 用当前数据目录里的 token 与端口生成真正的 `cordis.patch.yml`（gitignore）：

```yaml
- insert:
    - id: pas-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: pixel
        transport: streamable-http
        url: http://127.0.0.1:38127/mcp
        headers: { Authorization: 'Bearer <token>' }
        failOnStartupError: false
        startupTimeoutMs: 10000
        toolCallTimeoutMs: 60000
```

token 存在 `<dataDir>/.pas-token`（默认在平台数据目录，不在仓库里），核心启动时读取；生成器写入同一个值，因此不需要手工同步。**换端口或数据目录后重启 DSH** 才会读取新的补丁。

安装后 23 个工具以 `mcp__pixel__*` 出现，`pixel` 也在 MCP 资源服务器列表里。

## 6. 验收证据

- `packages/projection/test/*`：PNG 五种 filter 往返、灰度/RGB 解码、缩放不引入新颜色、`viewKey` 稳定性、感知树 shape 与截断、区域统计。
- `packages/mcp-server/test/tools.test.ts`：真实 MCP 客户端（InMemoryTransport）走 tools/list、能力、创建、绘制、观察（解码内联 PNG 与内核合成哈希比对）、导出 + `resources/read`、事件、非法参数、过期版本、计划 + 步骤撤销。
- `tools/smoke-mcp-http.mjs`：真实 Streamable HTTP 传输下的同一套流程。
- DSH 实测：agent 通过 `mcp__pixel__*` 画了 64×64 夜景小屋，`get_observation` 返回 1× 与 8× 两张 PNG（会话里可见），`export_png` → `resources/read` 成功，`save_document` 落盘 rev 6。

## 7. 已知缺口

| 缺口 | 影响 | 计划 |
| --- | --- | --- |
| `import_png` 只接受受管资源 URI | 外部 PNG 通过 Web 上传进入；Agent 不能直接读本地文件（这是有意的安全边界） | M5 可加资源上传工具 |
| 无 MCP 资源订阅 | 事件靠轮询，UI 有 1.5s 延迟 | 首版接受 |
| 浏览器渲染未做视觉验证 | 本机无浏览器自动化；页面/JS 与 API 已通过 HTTP 验证 | 有浏览器时补 Playwright 或人工确认 |
| 计划/任务不持久化 | 核心重启后计划清空 | 与幂等表一起处理 |
| token 由本地生成器写入 bundle 补丁 | 补丁含本机凭据，不能提交；换端口/目录后需要重启 DSH | 后续可用 `!!js`/凭据服务消除本地补丁 |
| Origin 校验未实现 | 本机回环 + token 已挡住跨站写请求的主要路径 | M5 补 `Origin`/`Sec-Fetch-Site` 检查 |
| 性能未实测 | AC-15 仍是设计目标 | M5 |
