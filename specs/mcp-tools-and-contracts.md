# MCP 工具与各层接口契约

本文是 M0 契约的可读版本：**每个工具做什么、参数与结果的形状、以及一次调用从 MCP 边界一路落到像素内核时，每一层各自承诺什么**。

代码事实来源（本文与之一致，改动必须同步这两处）：

- 工具与 JSON Schema：[`packages/protocol/src/tools.ts`](../packages/protocol/src/index.ts)、[`packages/protocol/src/schemas.ts`](../packages/protocol/src/schemas.ts)
- 冻结快照：[`tools.v1.json`](../packages/protocol/test/__snapshots__/tools.v1.json)（`node tools/run-tests.mjs --update` 更新）
- 领域类型：[`packages/domain/src/command.ts`](../packages/domain/src/command.ts) 等
- 内核接口：[`packages/kernel/src/ops.ts`](../packages/kernel/src/ops.ts)

标记约定：**✅ 已实现** / **⏳ 仅契约（M2/M3 实现）**。

---

## 1. 分层总览

```
Agent(LLM) ──JSON-RPC──▶ MCP Server ──validate/serialize──▶ Application ──命令──▶ Kernel ──▶ Domain(值对象)
                              │                                  │                        │
                              └──────── structuredContent ◀──────┴── Event / Projection ◀─┘
```

| 层 | 职责 | 承诺什么 | 不承诺什么 | 现状 |
| --- | --- | --- | --- | --- |
| L1 MCP 传输 | tools/list、tools/call、内容块、resources/read | Schema 可发现、结果可解析、错误映射 | 不解释业务，不写状态 | ⏳ M3 |
| L2 工具契约 | 23 个工具的入参/出参/错误语义 | 参数校验失败必为 `INVALID_ARGUMENT`，结构稳定 | 不保证每个工具都已落地 | ✅ 已冻结 |
| L3 命令层 | 信封校验、幂等、版本、编辑权、提交 | 单写入者、幂等、过期拒绝、`committed` 可信 | 不做像素算法 | ✅ M2（`createDocumentService`） |
| L4 像素内核 | 几何/填充/选区/合成/逆补丁 | 同输入同输出、失败无部分写入、选区裁剪 | 不知道 Agent、不知道版本号 | ✅ M1 |
| L5 领域模型 | 文档/图层/选区/调色板/语义节点/错误码 | 不变量与类型 | 不做 I/O | ✅ M0 |

依赖方向只允许向下：`MCP → 工具契约 → 命令层 → 内核 → 领域`，反向引用由 `tools/check-deps.mjs` 拦截。

---

## 2. 公共契约（所有写工具共享）

### 2.1 请求信封

写工具的 MCP `arguments` 是**扁平**的，不套 `payload`：

```jsonc
{
  "documentId": "doc_7f3a",
  "operationId": "op_20261202_0001",   // 幂等键，调用方生成
  "baseRevision": 18,                   // 乐观并发：必须等于当前版本
  // ...工具自己的参数
}
```

- `operationId`：字符串 1—64。同 ID + 同参数 → 返回**首次结果**，不重复写入；同 ID + 不同参数 → `IDEMPOTENT_MISMATCH`。
- `baseRevision`：整数。与当前版本不等 → `REVISION_CONFLICT`（`retryable: true`，先重新观察再换新 ID）。
- `actor`（user / agent / system）**不由参数传入**，由连接身份决定；payload 里出现 `actor` 一律忽略或拒绝（AC-13）。

### 2.2 结果

```ts
interface CommandResult {
  ok: boolean                 // 与 committed 正交：ok=false 也可以 committed=true
  documentId: string
  operationId: string
  committed: boolean          // 文档是否已被修改
  baseRevision?: number
  revision?: number           // 成功提交后的新版本
  changedBounds?: Bounds[]    // 变更区域，供 UI 高亮与增量判断
  error?: MachineError
}
```

两条硬规则：

1. `committed: false` → 可用**同一** `operationId` 重试；`committed: true` → 换新 ID 再重试，否则会命中幂等返回旧结果。
2. 超时导致 `committed` 未知时，客户端必须先用原 ID 查询，**不得**生成新 ID 直接重画（AC-09）。

### 2.3 错误码（14 个，domain 定义、protocol 再导出）

| 错误码 | 语义 | 客户端动作 | retryable |
| --- | --- | --- | --- |
| `INVALID_ARGUMENT` | 参数或领域规则不合法 | 修正参数，不自动重试 | false |
| `DOCUMENT_NOT_FOUND` | 文档未打开/不存在 | 创建或打开 | false |
| `REVISION_CONFLICT` | baseRevision 过期 | 重新观察 → 新 operationId | true |
| `LEASE_HELD` | 对端持有编辑权 | 请求交接或等待 | true |
| `LEASE_LOST` | 旧 lease generation 写入 | 停止任务，重新获取 | false |
| `IDEMPOTENT_MISMATCH` | 同 ID 不同参数 | 更换 operationId | false |
| `EVENT_GAP` | 事件游标失效 | 全量恢复状态 | false |
| `LIMIT_EXCEEDED` | 尺寸/批量/响应超限 | 缩小请求 | false |
| `COMMAND_CANCELLED` | 中止导致未提交 | 视任务状态决定 | true |
| `SNAPSHOT_UNAVAILABLE` | 图片投影暂不可用 | 保留结构结果，重试观察 | true |
| `VISUAL_UNSUPPORTED` | 宿主不能消费图片 | 结构化降级 | false |
| `STORAGE_WRITE_FAILED` | 快照/日志写失败 | 保留内存状态，提示未保存 | true |
| `RECOVERY_REQUIRED` | 需先恢复 | 阻止写入，执行恢复 | false |
| `INTERNAL_ERROR` | 未分类异常 | 依据 `committed` 决定 | false |

映射实现：`normalizeError()`（`packages/protocol/src/errors.ts`）——`DomainError` 保留原码，`ZodError` → `INVALID_ARGUMENT` 并附 `details.issues`，其他 → `INTERNAL_ERROR`（消息截断 512 字符，不外泄堆栈）。

### 2.4 共享数据结构

| 结构 | 形状 | 约束 |
| --- | --- | --- |
| `Bounds` | `{x, y, width, height}` | 整数；`x,y ≥ 0`；`width,height ≥ 1`；`x+width ≤ 画布宽` |
| `Point` | `{x, y}` | 整数，**允许越界**（写命令按画布与选区裁剪） |
| `Color` | `{r,g,b,a}` 或 `"#rgb"` / `"#rrggbb"` / `"#rrggbbaa"` | 分量 0—255；省略 alpha 视为 255 |
| `MachineError` | `{code, message, details?, retryable?}` | code 必须是上表之一 |

---

## 3. 23 个 MCP 工具

### 3.1 能力与文档（6 个）

| 工具 | kind | 入参 | 出参 | 说明 |
| --- | --- | --- | --- | --- |
| `get_capabilities` | read | `{}` | `{protocolVersion, limits, visual:{mode,supported,reason?}, host?}` | 开工前第一调用；`visual.mode = structured-fallback` 时不得声称看过图 |
| `create_document` | write | `operationId, width, height, background?, palette?, projectId?` | `{documentId, revision, width, height}` | 尺寸 1—512；默认 1 图层 + 16 色板；**没有 baseRevision** |
| `open_document` | session | `projectId` | `{documentId, revision}` | 打开受管工作区项目；关 UI ≠ 关文档 |
| `save_document` | write | `documentId, operationId, baseRevision?` | `{documentId, persistedRevision, savedAt?}` | 落盘，返回已持久化版本；保存成功 ≠ 可导出 |
| `close_document` | session | `documentId, operationId?` | `{documentId, closed}` | 关闭前强制最终保存；核心进程继续运行 |
| `export_png` | read | `documentId, revision?` | `{documentId, revision, resourceUri, bytes, file?}` | 导出**不产生 revision**，故不需要信封；会写文件，`file` 是落盘钩子返回的绝对路径 |

### 3.2 观察（2 个）

| 工具 | kind | 入参 | 出参 |
| --- | --- | --- | --- |
| `get_observation` | read | `documentId, revision?, scales?, region?, layerIds?, treeDepth?, inlineImages?, includeEditorTree?` | `{documentId, revision, visual, tree, views?, document?, diagnostics[]}` |
| `get_events` | read | `documentId, afterSeq?, limit?` | `{events[], nextSeq, hasMore}` |

`get_observation` 的三类投影共享同一个 `documentId + revision`：

- **结构投影**：`tree.roots = ["editor","scene"]`，节点只有 `named-object` / `pixel-region` / `unnamed-raster`，不允许从像素推断"房子"。
- **图像投影**：`scales ∈ {1,2,4,8,"fit"}`，最多 3 个；`fit` = 长边不超过 512 的最大整数倍，返回时给出**解析后的整数倍**。`inlineImages=false` 或超出字节上限 → 只给 `resourceUri` 并附 `inlineOmitted` 原因。
- **诊断投影**：`diagnostics` 用 `MachineError` 表达"图没生成出来"，绝不伪造成"已观察成功"。

### 3.3 编辑权与任务（4 个）

| 工具 | kind | 入参 | 出参 | 关键语义 |
| --- | --- | --- | --- | --- |
| `acquire_edit_control` | write | 信封 + `waitMs?` | `{lease, granted}` | 空闲即成功；对端写入中返回 `LEASE_HELD` 或排队；交接不打断当前原子命令 |
| `release_edit_control` | write | 信封 | `{lease}` | generation 递增；旧持有者后续写入 `LEASE_LOST` |
| `update_plan` | write | 信封 + `planId, goal, steps[], currentStepId?` | `CommandResult` | 计划不写像素；步骤只有命令全部提交后才能 completed |
| `cancel_task` | write | 信封 + `taskId, mode` | `CommandResult` | `after-current` / `rollback-current`；后者仅当命令自身支持回滚，否则 `INVALID_ARGUMENT` |

`lease` 形状：`{holder: "user"|"agent"|"none", generation, state: "idle"|"writing"|"handoff"|"closed", requestId?}`。

### 3.4 绘画与选区（5 个）

| 工具 | kind | 入参 | 说明 |
| --- | --- | --- | --- |
| `draw` | write | 信封 + `tool: brush\|eraser\|line\|rect\|ellipse, points[], color?, size?, layerId?, mode?` | 一次调用 = 一个原子命令；`points` 上限 4096、`size` 1—16，均由应用层校验并返回 `LIMIT_EXCEEDED`；`mode` 只对 rect/ellipse 生效；选区语义只有 replace |
| `fill_region` | write | 信封 + `x, y, color, layerId?` | 4 连通扫描线，容差 0；起点在同色区域 → 不产生版本 |
| `set_selection` | write | 信封 + `bounds \| null` | `null` = 清除选区；选区变化本身产生版本与事件 |
| `move_selection` | write | 信封 + `dx, dy, layerId?` | 选区内像素整体平移，源区域清空；结果额外返回 `selectionBounds` |
| `replace_colors` | write | 信封 + `from, to, layerIds?, selectionOnly?` | 显式批量替换；改调色板**不会**触发替换 |

### 3.5 结构管理（3 个）

| 工具 | kind | 入参 | 备注 |
| --- | --- | --- | --- |
| `manage_layers` | write | 信封 + `action: add\|remove\|rename\|reorder\|set-visible\|set-opacity\|set-active, layerId?, name?, visible?, opacity?, afterLayerId?` | 图层数组从底到顶；≤16 层；活动图层必须存在 |
| `manage_palette` | write | 信封 + `action: add\|remove\|update\|select, entryId?, color?, index?` | 改条目不改像素；≤256 条 |
| `manage_semantic_nodes` | write | 信封 + `action: create\|rename\|delete, nodeId?, name?, kind?, bounds?, layerIds?` | 只记录**已知来源**语义；删除节点不级联删像素 |

### 3.6 历史与导入导出（3 个）

| 工具 | kind | 入参 | 备注 |
| --- | --- | --- | --- |
| `undo` | write | 信封 + `target: {operationId} \| {stepId}` | 产生新版本，日志只追加；步骤撤销部分失败返回 `completedUndoOperations` + `remainingUndoOperations` |
| `redo` | write | 同上 | 同上 |
| `import_png` | write | 信封 + `resourceUri, asNewLayer` | 只接受白名单 URI；导入像素只成为 `unnamed-raster`/`pixel-region` |

---

## 4. 一层一例：`draw` 往下走

### L2 工具契约（Agent 视角）

```json
{
  "documentId": "doc_7f3a", "operationId": "op_42", "baseRevision": 18,
  "tool": "line", "points": [{"x": 2, "y": 3}, {"x": 9, "y": 3}],
  "color": "#ef7d57", "size": 1, "layerId": "layer_0"
}
```

校验（⏳ M3 在 MCP 边界执行，✅ 现在可复用 zod schema）：`points.length ≥ 1`、坐标整数、`size ∈ 1..16`、颜色合法 → 否则 `INVALID_ARGUMENT`。

### L3 命令层（⏳ M2）

```ts
const envelope: CommandEnvelope<DrawPayload> = {
  documentId, operationId, baseRevision, payload,
}
// 执行顺序固定：Schema → 领域 → 幂等 → 编辑权 → baseRevision → 应用 → 投影 → 持久化 → 事件
```

承诺：重复 `operationId` 返回首次结果；`baseRevision` 过期即拒绝；写入必须持有 lease。

### L4 内核（✅ M1）

```ts
paintLine(layer, { width, height }, from, to, { color, size?: 1, selection })
  : { patch: RegionPatch | null, changedBounds: Bounds | null }
```

内核只认 `Layer`（含 `Uint32Array` 像素）与 `Selection`；它不知道 documentId、版本号或调用者。

### L5 领域值（✅ M0）

`Layer` 是不可变值对象（`{id, name, visible, opacity, pixels}`）；写操作就地改 `pixels` 并返回逆补丁，由上层决定是否替换文档对象、递增 revision。

### 结果回流

```
CommandResult{ok:true, committed:true, baseRevision:18, revision:19, changedBounds:[...]
              + PATCH 已存历史（M2）}
→ UI: document.changed(seq=..., revision=19, changedBounds)
→ Agent: 可选 get_observation(revision=19) 复核
```

---

## 5. 事件契约（7 类）

| 事件 | 触发 | 携带 |
| --- | --- | --- |
| `document.changed` | 像素或文档属性提交 | `seq, revision, operationId, actor, changedBounds` |
| `selection.changed` | 选区变化 | `seq, revision, bounds` |
| `lease.changed` | 编辑权变化 | `holder, state, generation, requestId` |
| `plan.changed` | 计划/步骤状态 | `planId, stepId, status` |
| `task.updated` | 任务开始/进度/中止/失败 | `taskId, status, completedCommands` |
| `projection.failed` | 图片或投影失败 | `revision, code, retryable` |
| `persistence.changed` | 保存开始/成功/失败 | `persistedRevision, error?` |

- `seq` 单调递增，**与 `revision` 分离**：一次提交可能产生 0 或 N 条事件（例如投影失败不改变 revision）。
- `get_events(afterSeq)` 返回 `nextSeq` 与 `hasMore`；游标已被压缩 → `EVENT_GAP`，客户端只做全量替换，**不重放本地未提交输入**。

---

## 6. 图片与资源契约

| 场景 | 返回 |
| --- | --- |
| 小图、要求内联 | `structuredContent.views[].scale` + MCP `image/png` 内容块 |
| 大图或 `inlineImages:false` | `resource_link` → `pixel-art://documents/{id}/revisions/{rev}/views/{viewKey}` |
| 导出 | `pixel-art://documents/{id}/revisions/{rev}/exports/{exportId}` |
| 越权/非法 | `file://`、目录穿越、非白名单 scheme 全部拒绝（✅ 已有正则与单测） |

`viewKey` 是规范选项的哈希，不含凭据与文件路径；读取资源时重新校验文档、版本与缓存是否存在，不存在则 `SNAPSHOT_UNAVAILABLE`（可重试）。

---

## 7. 契约演进规则

1. 任何工具名、字段名、错误码变更 → 同步改 `tools.ts` + 运行 `node tools/run-tests.mjs --update` + **人工 review** 快照 diff；
2. 不兼容变更（删字段、改语义）必须提升 `PROTOCOL_VERSION` 主版本；
3. `limits` 数值只能通过 `packages/protocol/src/version.ts` 修改，禁止在各处硬编码；
4. 新增工具必须同时给出：`kind`、input/output schema、是否携带信封、失败码、以及对应的 AC 场景。

---

## 8. 现状与缺口（诚实清单）

**已实现（可运行、有测试）**

- 23 个工具的 Schema、`assertUniqueToolNames`、快照测试；
- 错误码集合与 `normalizeError`；
- 资源 URI 白名单；
- 内核全部绘画原语、逆补丁、合成、哈希；
- L3 命令层：串行队列、revision、幂等表、编辑权（含 D1/D2/D3 空闲释放）、历史与撤销/重做、事件发布（M2）；
- A1 持久化：原子快照 + 追加日志 + 崩溃恢复，含 `RECOVERY_REQUIRED` 的四种失败路径（M2）。

**仅契约、尚未实现**

- MCP 服务、`structuredContent` 封装、图片内容块、`resources/read`（M3）——因此 Agent 现在还**不能**通过 MCP 直接调用这些命令；
- `get_observation` / `get_events` / `get_capabilities` 的投影实现（M3）；
- `open_document`、`import_png`、`export_png` 的适配器实现（M3）；
- 计划与任务命令（`update_plan` / `cancel_task`）与步骤级撤销（M2.5）；
- `export_png` 归为 read（无版本副作用）但会写文件，若后续要求编辑权则需重新归类。

**已解决（2026-12-02 决策）**

| 原问题 | 决策 | 落点 |
| --- | --- | --- |
| 容量超限时协议层与领域层给出两个错误码 | 协议层只判结构；容量由应用/领域层判，统一 `LIMIT_EXCEEDED` | `tools.ts` 移除容量 `max()`，见 [responsibility-and-errors.md](responsibility-and-errors.md) §2 |
| `selectionMode: add/subtract` 接受但内核未实现 | 从契约删除，只保留 replace | `draw` schema 移除该字段 |
| `undo/redo` 用 `targetKind + targetId` | 协议层改为 `target: {operationId} \| {stepId}`；内核层的 (kind, id) 由应用层翻译，不出现在 wire format | `tools.ts` 的 `undoTargetSchema` |
| 多余参数被静默丢弃 | 所有工具顶层 input 改 `.strict()`，未知参数直接 `INVALID_ARGUMENT` | `TOOLS = RAW_TOOLS.map(asStrict)` |
