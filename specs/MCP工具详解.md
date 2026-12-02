# Pixel Agent Studio · MCP 工具详解（历史版：23 个）

> **2026-12 变更（请先读）**：当前版本只有 **21 个工具**，且**不持久化文档**。
> - `open_document`、`save_document` 已删除；
> - `export_png` 的入参新增**必填** `directory`（PNG 写入目录，通常是 Agent 的工作区）；
> - `create_document` 不再接受 `projectId`；`close_document` 关闭即丢弃内存文档。
>
> 本文其余内容（含 23 个工具的目录、`persistence.changed` 事件、保存/打开章节）是升级前的契约记录，仅作历史参考。当前契约以 `packages/protocol/src/tools.ts` 与 [mcp-tools-and-contracts.md](mcp-tools-and-contracts.md) 为准。

> 这份文档只回答一件事：**Agent 面对这 23 个工具时，每个工具归哪个模块、干什么、每个参数是什么意思、什么时候该怎么用。**
>
> 契约来源：`packages/protocol/src/tools.ts`（工具定义）、`packages/protocol/src/schemas.ts`（公共结构）、`packages/protocol/src/version.ts`（限制值）。

## 0. 读之前要知道的三件事

**第一，标记含义。** 每个工具标注了实现状态：

- ✅ **已实现**：内核逻辑已经在跑，有单元测试；
- ⏳ **仅契约**：参数与结果形状已冻结，但服务端还没接（M2 命令层 / M3 MCP 服务）。

换句话说，本文里的 JSON 示例是**契约示例**，描述"调用应该长这样、返回应该长那样"，不是"现在就能跑通"的实测记录。这一点在 §10 再集中说明。

**第二，kind 三种。** `read` 只读不写；`write` 会改文档、必须带幂等信封；`session` 管会话生命周期（打开/关闭），介于两者之间。

**第三，坐标与颜色是全局约定。** 坐标一律整数、原点左上；越界不报错、按画布裁剪。颜色可以写 `{"r":255,"g":0,"b":0,"a":255}`，也可以写 `"#ff0000"`（省略 alpha 视为不透明）。

---

## 1. 九个模块

工具不是平铺的 23 个按钮，它们分属九个模块。模块决定"这个工具该在什么时候被想起来"。

| 编号 | 模块 | 管什么 | 对应工具 |
| --- | --- | --- | --- |
| CAP | 能力探测 | 我能不能看图、有什么限制 | `get_capabilities` |
| DOC | 文档会话 | 新建/打开/保存/关闭文档 | `create_document`、`open_document`、`save_document`、`close_document` |
| OBS | 观察 | 看画面、看结构、看事件 | `get_observation`、`get_events` |
| LEASE | 编辑权 | 谁在写、何时交接 | `acquire_edit_control`、`release_edit_control` |
| PLAN | 计划与任务 | 步骤进度、中止 | `update_plan`、`cancel_task` |
| PAINT | 绘画 | 画笔/橡皮/几何/填充/选区 | `draw`、`fill_region`、`set_selection`、`move_selection` |
| STRUCT | 结构管理 | 图层、调色板、语义节点 | `manage_layers`、`manage_palette`、`manage_semantic_nodes` |
| HIST | 历史 | 撤销、重做、批量替换 | `undo`、`redo`、`replace_colors` |
| IO | 导入导出 | PNG 进、PNG 出 | `import_png`、`export_png` |

---

## 2. 图一：模块与依赖关系

```text
                          ┌───────────────────────────────┐
                          │          Agent (LLM)          │
                          └───────────────┬───────────────┘
                                          │ MCP / tools-call
                          ┌───────────────▼───────────────┐
                          │     L1 MCP Server  (M3)       │
                          └───────────────┬───────────────┘
        ┌───────────┬───────────┬─────────┴─────────┬───────────┬───────────┐
        ▼           ▼           ▼                   ▼           ▼           ▼
     [ CAP ]     [ DOC ]     [ OBS ]            [ LEASE ]   [ PLAN ]    [ PAINT ]
     能力探测     文档会话     观察                编辑权      计划任务     绘画
        │           │           │                   │           │           │
        │           │           │                   │           │           │
        │           │           │            ┌──────┴───────────┴───────────┘
        │           │           │            │   （写入前必须先拿到编辑权）
        │           │           │            ▼
        │           │           │        [ STRUCT ]          [ HIST ]
        │           │           │      图层/调色板/语义    撤销/重做/换色
        │           │           │            │                  │
        │           ▼           ▼            ▼                  ▼
        └──────► ┌──────────────────────────────────────────────────┐
                 │        L3 命令层：幂等 / 版本 / 编辑权 / 历史    │  (M2)
                 └───────────────────────┬──────────────────────────┘
                                         ▼
                 ┌──────────────────────────────────────────────────┐
                 │   L4 像素内核：几何 / 填充 / 合成 / 逆补丁        │  (M1 ✅)
                 └───────────────────────┬──────────────────────────┘
                                         ▼
                 ┌──────────────────────────────────────────────────┐
                 │   L5 领域模型：文档 / 图层 / 选区 / 错误码        │  (M0 ✅)
                 └──────────────────────────────────────────────────┘
                                         │
                 [ IO ] 导入导出 ────────┘  （IO 绕过绘画层，直接落到命令层）
```

读图要点：

- 只有 `PAINT` / `STRUCT` / `HIST` 三组会改像素或文档属性，它们全部要先拿编辑权，并且全部经过 L3 命令层；
- `OBS` 是唯一"不需要编辑权也能用"的写入旁观者；
- `IO` 不参与绘画链路，但同样走命令层（这样才能幂等与回滚）。

---

## 3. 图二：工具调用依赖（谁必须先于谁）

```text
                     ┌────────────────────┐
                     │ get_capabilities   │  ← 强烈建议第一个调用
                     └─────────┬──────────┘
              ┌────────────────┴─────────────────┐
              ▼                                  ▼
     ┌──────────────────┐               ┌──────────────────┐
     │ create_document  │               │ open_document    │
     └────────┬─────────┘               └────────┬─────────┘
              └──────────────┬───────────────────┘
                             ▼
                    ┌──────────────────────┐
                    │ acquire_edit_control │  ← 写入的前提
                    └──────────┬───────────┘
                               ▼
        ┌──────────┬───────────┼───────────┬─────────────────┐
        ▼          ▼           ▼           ▼                 ▼
   set_selection  draw   fill_region  move_selection   manage_layers
        │          │           │           │            manage_palette
        └──────────┴─────┬─────┴───────────┘            manage_semantic_nodes
                         ▼
              ┌────────────────────┐
              │ get_observation    │  ← 验证结果、决定下一步
              │ get_events         │  ← 接管后读别人的改动
              └─────────┬──────────┘
                        ▼
              ┌────────────────────┐
              │ update_plan        │  ← 打点：哪一步完成了
              └─────────┬──────────┘
                        ▼
     ┌──────────────┬──────────────┬───────────────┬──────────────┐
     ▼              ▼              ▼               ▼              ▼
 export_png   save_document   import_png    replace_colors    undo / redo
                                   │                                │
                                   └──────────► release_edit_control ◄┘
                                                        │
                                                        ▼
                                          cancel_task / close_document
```

一句话总结依赖：**不拿编辑权不能写；写完不观察等于盲画；观察前没有文档等于空谈。**

---

## 4. 总览表

| # | 工具 | 模块 | kind | 需要幂等信封 | 常见前置 |
| --- | --- | --- | --- | --- | --- |
| 1 | `get_capabilities` | CAP | read | ❌ | — |
| 2 | `create_document` | DOC | write | ⚠ 只要 `operationId` | `get_capabilities` |
| 3 | `open_document` | DOC | session | ❌ | — |
| 4 | `save_document` | DOC | write | ✅ | 有未保存改动 |
| 5 | `close_document` | DOC | session | ❌ | 任务已收尾 |
| 6 | `get_observation` | OBS | read | ❌ | 任意写入之后 |
| 7 | `get_events` | OBS | read | ❌ | 用户接管后 / 断线重连 |
| 8 | `acquire_edit_control` | LEASE | write | ✅ | 有文档 |
| 9 | `release_edit_control` | LEASE | write | ✅ | 自己持有编辑权 |
| 10 | `update_plan` | PLAN | write | ✅ | 拿到编辑权前后均可 |
| 11 | `cancel_task` | PLAN | write | ✅ | 有进行中任务 |
| 12 | `draw` | PAINT | write | ✅ | 编辑权 + 文档 |
| 13 | `fill_region` | PAINT | write | ✅ | 编辑权 + 文档 |
| 14 | `set_selection` | PAINT | write | ✅ | 编辑权 + 文档 |
| 15 | `move_selection` | PAINT | write | ✅ | 存在活动选区 |
| 16 | `manage_layers` | STRUCT | write | ✅ | 编辑权 + 文档 |
| 17 | `manage_palette` | STRUCT | write | ✅ | 编辑权 + 文档 |
| 18 | `manage_semantic_nodes` | STRUCT | write | ✅ | 至少有一个图层 |
| 19 | `undo` | HIST | write | ✅ | 有历史记录 |
| 20 | `redo` | HIST | write | ✅ | 有被撤销的命令 |
| 21 | `replace_colors` | HIST | write | ✅ | 至少一层有该颜色像素 |
| 22 | `import_png` | IO | write | ✅ | 受管资源已存在 |
| 23 | `export_png` | IO | read | ❌ | 有文档 |

> 全书按模块顺序展开，共 23 个小节；`replace_colors` 虽然归在 HIST（走同一套版本与撤销机制），但功能上属于批量改色，在第 §6.7.3 节单独说明。

---

## 5. 所有写工具共享的四个概念

在逐个讲工具之前，先把重复出现的字段讲透，后面不再赘述。

### 5.1 幂等信封：`documentId` + `operationId` + `baseRevision`

| 字段 | 类型 | 范围 | 含义 |
| --- | --- | --- | --- |
| `documentId` | string | 1—64 字符 | 目标文档。`create_document` 不需要它（文档还不存在） |
| `operationId` | string | 1—64 字符 | **你自己生成的**命令编号。用于幂等与日志追踪 |
| `baseRevision` | integer | ≥ 0 | 你**这次写入所基于的版本号**。必须等于服务端当前版本 |

三条铁律：

1. 同一个 `operationId` 重复提交、参数相同 → 返回**第一次**的结果，不再写一遍；
2. 同一个 `operationId`、参数不同 → `IDEMPOTENT_MISMATCH`（说明你重用了编号，换一个）；
3. `baseRevision` 不等于当前版本 → `REVISION_CONFLICT`，必须先重新观察、再换新编号重试。

**为什么这么设计**：Agent 会超时、会重试、会并发。有了幂等，重试是安全的；有了 `baseRevision`，两个人同时写不会静默覆盖。

### 5.2 结果对象 `CommandResult`

所有 `write` 工具（除了会话类的三种）返回同一个形状：

```jsonc
// 成功
{
  "ok": true,
  "documentId": "doc_7f3a2c",
  "operationId": "op-0007",
  "committed": true,        // 文档到底改没改
  "baseRevision": 18,
  "revision": 19,           // 改完之后的新版本
  "changedBounds": [{"x": 2, "y": 3, "width": 8, "height": 1}]
}
// 失败（error 字段只在失败时出现）
{
  "ok": false,
  "documentId": "doc_7f3a2c",
  "operationId": "op-0008",
  "committed": false,
  "error": {"code": "REVISION_CONFLICT", "message": "baseRevision 18 已过期，当前 21", "retryable": true}
}
```

`ok` 和 `committed` 是**两个独立维度**，这点最容易用错：

| 情况 | `ok` | `committed` | 怎么办 |
| --- | --- | --- | --- |
| 完全成功 | true | true | 继续 |
| 参数错，什么都没写 | false | false | 修参数，换新 `operationId` |
| 写到一半被打断，但事务已回滚 | false | false | 同上 |
| 命令提交了，但后续投影（图片）失败 | true | true | 状态是好的，图片重试取 |
| 超时，不知道写没写 | —（无响应） | 未知 | **先查**：用原 `operationId` 再发一次，看返回 |

最后一行是重点：超时后不能直接换个 ID 重画，否则会画两遍。

### 5.3 错误码（14 个）

| 错误码 | 什么时候出现 | 客户端该做什么 | 可重试 |
| --- | --- | --- | --- |
| `INVALID_ARGUMENT` | 参数不合法、违反领域规则 | 改参数 | 否 |
| `DOCUMENT_NOT_FOUND` | 文档没打开 / 已关闭 | 先创建或打开 | 否 |
| `REVISION_CONFLICT` | `baseRevision` 过期 | 重新观察 → 新 ID | 是 |
| `LEASE_HELD` | 别人正在写（用户接管中） | 请求交接或等待 | 是 |
| `LEASE_LOST` | 你的编辑权已过期 | 停止，重新申请 | 否 |
| `IDEMPOTENT_MISMATCH` | 同 ID 不同参数 | 换 `operationId` | 否 |
| `EVENT_GAP` | 事件游标被压缩 | 全量重新观察 | 否 |
| `LIMIT_EXCEEDED` | 超尺寸、超批量、超响应 | 缩小请求 | 否 |
| `COMMAND_CANCELLED` | 被中止且未提交 | 视任务状态决定 | 是 |
| `SNAPSHOT_UNAVAILABLE` | 图片暂时生成失败 | 用结构结果，稍后重试看图 | 是 |
| `VISUAL_UNSUPPORTED` | 当前模型看不了图 | 走结构化降级 | 否 |
| `STORAGE_WRITE_FAILED` | 磁盘写失败 | 提示未保存，稍后重试 | 是 |
| `RECOVERY_REQUIRED` | 数据需要先恢复 | 停止写入，先恢复 | 否 |
| `INTERNAL_ERROR` | 未分类异常 | 看 `committed` 决定 | 否 |

### 5.4 图片返回的三种形态

`get_observation` 可能要给你图，取决于三件事：你请求的尺度、图片大小、宿主能不能看图。

| 形态 | 你会看到 | 适用 |
| --- | --- | --- |
| 内联图片块 | MCP 结果里的 `image/png` 内容块，同时 `views[].scale` 标注倍数 | 小图、需要当场看 |
| 资源链接 | `views[].resourceUri = "pixel-art://documents/…/views/…"`，附 `inlineOmitted` 原因 | 大图、或你传了 `inlineImages: false` |
| 结构降级 | `visual.mode = "structured-fallback"`，只有树、统计、诊断 | 模型不能看图 |

**看到资源链接 ≠ 你已经看到了图。** 链接只是"图放在那儿"，能不能进模型上下文由宿主决定。

---

## 6. 逐个工具详解

### 6.1 能力与文档模块（CAP / DOC）

#### 6.1.1 `get_capabilities` — 我能做什么？

- **模块**：CAP 能力探测
- **kind**：read（不写任何东西）
- **状态**：⏳ 契约（M3）
- **功能**：开工前的自检。告诉你协议版本、尺寸/图层等硬限制、当前模型能不能消费图片、宿主适配情况。

**参数**：无（`{}`）。

**返回**

| 字段 | 含义 |
| --- | --- |
| `protocolVersion` | 协议版本，当前固定 `"1.0.0"` |
| `limits` | 限制表：`maxDocumentSize: 512`、`maxLayers: 16`、`maxBrushSize: 16` 等 |
| `visual.mode` | `"image+structure"`（能看图）或 `"structured-fallback"`（只能看结构） |
| `visual.supported` | 布尔，与 `mode` 一致 |
| `visual.reason` | 不能看图时的原因，例如"宿主附件功能未开启" |
| `host` | 宿主名/版本/附件开关（可选，Harness 适配层填） |

**示例：能看图**

```jsonc
// 调用
{}
// 返回（limits 为节选，实际返回全部 11 个限制项）
{
  "protocolVersion": "1.0.0",
  "limits": {"minDocumentSize": 1, "maxDocumentSize": 512, "maxLayers": 16,
             "maxPaletteEntries": 256, "maxBrushSize": 16, "maxScales": 3},
  "visual": {"mode": "image+structure", "supported": true},
  "host": {"name": "deepseek-harness", "version": "0.2.2-rc.5", "attachmentsEnabled": true}
}
```

**示例：纯文本模型（必须降级）**

```jsonc
{
  "visual": {
    "mode": "structured-fallback",
    "supported": false,
    "reason": "current model does not accept image input"
  }
}
```

**用它做决策**：`structured-fallback` 时，不要调用"看图评价画得好不好"这一步，改用 `get_observation` 的结构数据（图层、边界、颜色统计）来判断，并且**不要声称自己看过图**。

---

#### 6.1.2 `create_document` — 新建一张画布

- **模块**：DOC 文档会话
- **kind**：write
- **状态**：⏳ 契约（M2/M3）
- **功能**：创建一张静态像素画。默认得到 1 个透明图层 + 16 色默认调色板 + 无选区。

**参数**

| 参数 | 类型 | 必填 | 取值 | 含义 |
| --- | --- | --- | --- | --- |
| `operationId` | string | ✅ | 1—64 | 幂等编号。**注意：新建文档没有 `baseRevision`** |
| `width` | integer | ✅ | 1—512 | 画布宽（像素） |
| `height` | integer | ✅ | 1—512 | 画布高（像素） |
| `background` | color | ❌ | RGBA 或 hex | 背景色，默认全透明 |
| `palette` | color[] | ❌ | ≤256 项 | 自定义调色板，不传则用默认 16 色 |
| `layerName` | string | ❌ | 1—64 | 初始图层名，默认 `"Layer 0"` |
| `projectId` | string | ❌ | 1—64 | 直接落到受管工作区的某个项目名下 |

**返回**：`{ documentId, revision, width, height }`（`revision` 初始为 `0`）

**示例：64×64 透明画布**

```jsonc
// 调用
{"operationId": "op-0001", "width": 64, "height": 64}
// 返回
{"documentId": "doc_7f3a2c", "revision": 0, "width": 64, "height": 64}
```

**示例：带夜空底色 + 3 色调色板**

```jsonc
{
  "operationId": "op-0002",
  "width": 32, "height": 32,
  "background": "#0d122a",
  "palette": ["#0d122a", "#ef7d57", "#ffcd75"]
}
```

**示例：错误**

| 输入 | 结果 | 原因 |
| --- | --- | --- |
| `width: 0` | `INVALID_ARGUMENT` | Schema 层 `min(1)` |
| `width: 513` | `LIMIT_EXCEEDED`（期望） | 超出容量上限；当前 Schema 先拦成 `INVALID_ARGUMENT`，见 §10 |
| 同 `operationId` 再发一次 | 返回第一次的 `documentId` | 幂等，不会建出两张 |

---

#### 6.1.3 `open_document` — 打开已有项目

- **模块**：DOC 文档会话
- **kind**：session
- **状态**：⏳ 契约（M2）
- **功能**：把受管工作区里的项目读进内存，拿到 `documentId` 与当前版本。之后所有工具都用这个 `documentId`。

**参数**

| 参数 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `projectId` | string | ✅ | 工作区里的项目名（由 `create_document` 的 `projectId` 或启动参数确定） |

**返回**：`{ documentId, revision }`

**示例：接着上次继续画**

```jsonc
{"projectId": "night-cabin"}
// →
{"documentId": "doc_7f3a2c", "revision": 42}
```

**示例：错误**

- `projectId` 不存在 → `DOCUMENT_NOT_FOUND`（不是一个项目、不是一个已打开文档）。

**什么时候用**：会话重启、宿主重启、换一次对话继续改同一张图。关掉 UI 不影响文档，重开 UI 走的是观察而不是重放。

---

#### 6.1.4 `save_document` — 落盘

- **模块**：DOC 文档会话
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：把当前快照与日志写进受管工作区，返回"已持久化到哪个版本"。

**参数**

| 参数 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `documentId` | string | ✅ | 要保存的文档 |
| `operationId` | string | ✅ | 幂等编号 |
| `baseRevision` | integer | ❌ | 可选：只在指定版本保存；不传则保存当前版本 |

**返回**：`{ documentId, persistedRevision, savedAt? }`

**示例**

```jsonc
{"documentId": "doc_7f3a2c", "operationId": "op-0100", "baseRevision": 42}
// →
{"documentId": "doc_7f3a2c", "persistedRevision": 42, "savedAt": "2026-12-02T15:10:00Z"}
```

**示例：磁盘满**

```jsonc
{"error": {"code": "STORAGE_WRITE_FAILED", "message": "磁盘空间不足", "retryable": true}}
```

此时内存状态还在，不要对外声称"已保存"；`export_png` 仍然可用。

**注意**：`persistedRevision` 可能小于当前 `revision`（保存过程中又画了），这不是错误。

---

#### 6.1.5 `close_document` — 关闭文档

- **模块**：DOC 文档会话
- **kind**：session
- **状态**：⏳ 契约（M2）
- **功能**：关闭文档会话、释放内存。关闭前强制做一次最终保存。**核心进程继续运行**，其他人还能打开别的项目。

**参数**

| 参数 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `documentId` | string | ✅ | 要关的文档 |
| `operationId` | string | ❌ | 可选幂等编号 |

**返回**：`{ documentId, closed }`

**示例**

```jsonc
{"documentId": "doc_7f3a2c", "operationId": "op-0200"}
// →
{"documentId": "doc_7f3a2c", "closed": true}
```

**示例：错误** — 保存失败时返回 `STORAGE_WRITE_FAILED`，`closed: false`，文档保持打开（不能假装关成功了）。

---

### 6.2 观察模块（OBS）

#### 6.2.1 `get_observation` — 看画面/看结构

- **模块**：OBS 观察
- **kind**：read
- **状态**：⏳ 契约（M3）；内核侧合成、缩放、区域裁剪已实现
- **功能**：一次拿到"结构 + 图像 + 诊断"三件套，三者共享同一个 `documentId + revision`。这是 Agent 判断"画对没有"的唯一入口。

**参数**

| 参数 | 类型 | 必填 | 默认 | 含义 |
| --- | --- | --- | --- | --- |
| `documentId` | string | ✅ | — | 目标文档 |
| `revision` | integer | ❌ | 当前版本 | 读历史版本；没缓存则返回需刷新 |
| `scales` | array | ❌ | `[1, "fit"]` | 要几个尺度，最多 3 个；取值 `1/2/4/8/"fit"` |
| `region` | Bounds | ❌ | 全画布 | 只看某块区域 |
| `layerIds` | string[] | ❌ | 全部可见层 | 只导出这些图层 |
| `treeDepth` | integer | ❌ | 4 | 结构树深度 1—12，防止响应爆炸 |
| `inlineImages` | boolean | ❌ | true | false 时只给资源链接，不给内联图片 |
| `includeEditorTree` | boolean | ❌ | true | 是否包含 editor 命名空间（工具栏等） |

**`fit` 是什么**：把图放大到长边不超过 512 的**最大整数倍**（最近邻，不插值）。64×64 的图 → `fit = 8`，得到 512×512；512×512 的图 → `fit = 1`。

**返回**

| 字段 | 含义 |
| --- | --- |
| `documentId` / `revision` | 这份观察对应的文档与版本 |
| `visual` | 与 `get_capabilities` 相同的视觉能力标记 |
| `tree.roots` | 固定 `["editor","scene"]` |
| `tree.nodes` | 节点列表（稳定 ID、kind、name、bounds、actions） |
| `tree.truncated` | 树是否被 `treeDepth` 截断 |
| `views[]` | 每个尺度一条：`scale`、`bounds`、`bytes`、`resourceUri`、`inlineOmitted` |
| `document` | 文档摘要（尺寸、图层、选区、活动颜色） |
| `diagnostics[]` | 出错信息，用 `MachineError` 表达 |

**示例：正常的双尺度观察**

```jsonc
// 调用
{"documentId": "doc_7f3a2c", "scales": [1, "fit"]}
// 返回
{
  "documentId": "doc_7f3a2c",
  "revision": 19,
  "visual": {"mode": "image+structure", "supported": true},
  "tree": {"roots": ["editor", "scene"], "truncated": false,
           "nodes": [
             {"id": "scene/document", "kind": "document", "name": "night-cabin", "bounds": {"x":0,"y":0,"width":64,"height":64}},
             {"id": "node_house", "kind": "named-object", "name": "小屋", "bounds": {"x":8,"y":20,"width":48,"height":40}}
           ]},
  "views": [
    {"scale": 1, "bounds": {"x": 0, "y": 0, "width": 64, "height": 64}, "bytes": 16384},
    {"scale": 8, "bounds": {"x": 0, "y": 0, "width": 64, "height": 64}, "resourceUri": "pixel-art://documents/doc_7f3a2c/revisions/19/views/v8f1a"}
  ],
  "diagnostics": []
}
```

**示例：大图只给链接**

```jsonc
{"documentId": "doc_big", "scales": [1], "inlineImages": false}
// →
{"views": [{"scale": 1, "bounds": {...}, "bytes": 1048576,
            "resourceUri": "pixel-art://documents/doc_big/revisions/7/views/v21c9",
            "inlineOmitted": "inline images disabled by caller"}]}
```

**示例：图生成失败，但结构还在**

```jsonc
{
  "documentId": "doc_7f3a2c", "revision": 19,
  "tree": {"roots": ["editor","scene"], "truncated": false},
  "views": [],
  "diagnostics": [{"code": "SNAPSHOT_UNAVAILABLE", "message": "PNG 编码超时", "retryable": true}]
}
```

这里**不能**说"我看过图了"——诊断明确写着没生成出来。

**示例：只看局部**

```jsonc
{"documentId": "doc_7f3a2c", "region": {"x": 8, "y": 20, "width": 48, "height": 40}, "scales": [4]}
```

适合修细节时用：只传你正在改的那块，省上下文。

---

#### 6.2.2 `get_events` — 谁动了我的画

- **模块**：OBS 观察
- **kind**：read
- **状态**：⏳ 契约（M3）
- **功能**：从某个游标开始，增量读取用户与 Agent 的操作摘要。用户接管期间画的东西，靠它补齐。

**参数**

| 参数 | 类型 | 必填 | 默认 | 含义 |
| --- | --- | --- | --- | --- |
| `documentId` | string | ✅ | — | 目标文档 |
| `afterSeq` | integer | ❌ | 0 | 只返回序号大于它的**事件**（注意是 `seq`，不是 `revision`） |
| `limit` | integer | ❌ | 50 | 每页条数 1—200 |

**返回**：`{ events[], nextSeq, hasMore }`

**事件类型**（7 种）：

| 类型 | 什么时候出现 | 关键字段 |
| --- | --- | --- |
| `document.changed` | 像素或属性被提交 | `revision, operationId, actor, changedBounds` |
| `selection.changed` | 选区变了 | `bounds` |
| `lease.changed` | 编辑权转移 | `holder, generation` |
| `plan.changed` | 计划步骤变化 | `planId, status` |
| `task.updated` | 任务开始/进度/中止 | `taskId, status` |
| `projection.failed` | 图片生成失败 | `code, retryable` |
| `persistence.changed` | 保存结果 | `persistedRevision` |

**示例：接管后补读用户改动**

```jsonc
// 调用
{"documentId": "doc_7f3a2c", "afterSeq": 120, "limit": 50}
// 返回
{
  "events": [
    {"seq": 121, "revision": 43, "type": "document.changed", "actor": "user",
     "operationId": "user-op_8f2", "changedBounds": [{"x": 10, "y": 24, "width": 6, "height": 6}],
     "summary": "用户重绘了窗户"},
    {"seq": 122, "revision": 43, "type": "lease.changed", "summary": "编辑权交还给 Agent"}
  ],
  "nextSeq": 123,
  "hasMore": false
}
```

**示例：游标太旧**

```jsonc
{"error": {"code": "EVENT_GAP", "message": "事件日志已压缩，afterSeq=3 不可用", "retryable": false}}
```

处理方式：不要重放旧输入，直接 `get_observation` 全量拉一次新状态。

**`seq` 与 `revision` 的区别**：一个版本可能产生 0 条或 N 条事件（比如图片失败只发 `projection.failed`，版本不变）。所以增量读用 `seq`，判断状态用 `revision`。

---

### 6.3 编辑权模块（LEASE）

#### 6.3.1 `acquire_edit_control` — 申请画笔

- **模块**：LEASE 编辑权
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：拿到"我是唯一写入者"的资格。**任何改文档的工具都得先拿它。**

**参数**

| 参数 | 类型 | 必填 | 默认 | 含义 |
| --- | --- | --- | --- | --- |
| `documentId` / `operationId` / `baseRevision` | — | ✅ | — | 标准信封 |
| `waitMs` | integer | ❌ | 0 | 对方正在写时，最多等多久（0—30000 毫秒） |

**返回**：`{ lease, granted }`，`lease = {holder, generation, state, requestId?}`

**示例：空闲，立刻拿到**

```jsonc
{"documentId": "doc_7f3a2c", "operationId": "op-0010", "baseRevision": 18}
// →
{"granted": true, "lease": {"holder": "agent", "generation": 3, "state": "writing"}}
```

**示例：用户正在画，等 5 秒仍没等到**

```jsonc
{"documentId": "doc_7f3a2c", "operationId": "op-0011", "baseRevision": 18, "waitMs": 5000}
// →
{"error": {"code": "LEASE_HELD", "message": "用户持有编辑权", "retryable": true}}
```

**示例：拿到后，用户点了"接管"**

你下一次写入会收到：

```jsonc
{"error": {"code": "LEASE_LOST", "message": "编辑权已转交给用户，generation=4"}}
```

**这不是 bug**，是设计：接管只在当前原子命令结束后生效。收到就停手，别硬写。

**为什么有 `generation`**：防止旧持有者"醒来接着写"。generation 一变，旧持有者的所有命令立刻失效。

**用户空闲时怎么办（待拍板）**：如果用户在编辑权归他时不再操作，Agent 会一直拿不到写权限。设计上要加一条"空闲自动释放"：用户主动释放，或空闲超时后租约回到 `IDLE`（**不直接交给 Agent**，Agent 必须重新 acquire）。超时是否只在"有 Agent 在等"时才开始倒计时、算不算纯视图操作，见 [responsibility-and-errors.md](responsibility-and-errors.md) §4.3。

---

#### 6.3.2 `release_edit_control` — 放下画笔

- **模块**：LEASE 编辑权
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：主动交还写入权，让用户或其他 Agent 接手。

**参数**：仅标准信封。

**返回**：`{ lease }`（`holder` 变成 `"none"` 或 `"user"`）

**示例：任务结束交还**

```jsonc
{"documentId": "doc_7f3a2c", "operationId": "op-0500", "baseRevision": 44}
// →
{"lease": {"holder": "none", "generation": 5, "state": "idle"}}
```

**示例：没拿权就想交**

```jsonc
{"error": {"code": "INVALID_ARGUMENT", "message": "当前不持有编辑权", "retryable": false}}
```

**什么时候用**：任务完成、要观察/等待用户、被要求让出。长期占着不让，用户就没法手工修图。

---

### 6.4 计划与任务模块（PLAN）

#### 6.4.1 `update_plan` — 把思路写进计划

- **模块**：PLAN 计划与任务
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：创建或更新计划步骤，让用户和日志能看到"现在做到第几步"。**计划不写像素**，它只是进度板。

**参数**

| 参数 | 类型 | 必填 | 取值 | 含义 |
| --- | --- | --- | --- | --- |
| `documentId` / `operationId` / `baseRevision` | — | ✅ | — | 标准信封 |
| `planId` | string | ✅ | 1—64 | 计划编号；同一个 planId 反复调用是更新 |
| `goal` | string | ✅ | 1—512 | 一句话目标，给用户看 |
| `steps` | array | ✅ | 1—32 项 | 步骤列表 |
| `steps[].id` | string | ✅ | 1—64 | 步骤 ID，之后撤销要用 |
| `steps[].title` | string | ✅ | 1—512 | 步骤描述 |
| `steps[].status` | enum | ❌ | `pending/running/completed/failed/interrupted` | 不给默认 `pending` |
| `currentStepId` | string \| null | ❌ | — | 当前正在做的步骤 |

**返回**：标准 `CommandResult`

**示例：开工时排计划**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0020", "baseRevision": 0,
  "planId": "plan_cabin",
  "goal": "画一座 64×64 的夜间像素小屋",
  "steps": [
    {"id": "s1", "title": "铺夜空底色"},
    {"id": "s2", "title": "画墙体与屋顶"},
    {"id": "s3", "title": "画发光的窗户"},
    {"id": "s4", "title": "检查并导出"}
  ],
  "currentStepId": "s1"
}
```

**示例：完成一步，推进到下一步**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0030", "baseRevision": 2,
  "planId": "plan_cabin", "goal": "画一座 64×64 的夜间像素小屋",
  "steps": [
    {"id": "s1", "title": "铺夜空底色", "status": "completed"},
    {"id": "s2", "title": "画墙体与屋顶", "status": "running"},
    {"id": "s3", "title": "画发光的窗户", "status": "pending"},
    {"id": "s4", "title": "检查并导出", "status": "pending"}
  ],
  "currentStepId": "s2"
}
```

**示例：失败原因**

```jsonc
{"id": "s2", "title": "画墙体与屋顶", "status": "failed"}
```

**规则**：只有这一步需要的命令**全部提交成功**，才能标 `completed`。命令失败却把步骤标完成，是最容易骗过用户的行为。

---

#### 6.4.2 `cancel_task` — 叫停

- **模块**：PLAN 计划与任务
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：中止后续命令，并决定当前这条原子命令怎么处理。

**参数**

| 参数 | 类型 | 必填 | 取值 | 含义 |
| --- | --- | --- | --- | --- |
| `documentId` / `operationId` / `baseRevision` | — | ✅ | — | 标准信封 |
| `taskId` | string | ✅ | 1—64 | 要中止的任务 |
| `mode` | enum | ✅ | `after-current` / `rollback-current` | 当前命令做完再停 / 连当前命令一起回滚 |

**返回**：标准 `CommandResult`

**示例：用户接管，优雅停手**

```jsonc
{"documentId": "doc_7f3a2c", "operationId": "op-0600", "baseRevision": 30,
 "taskId": "task_cabin_1", "mode": "after-current"}
// →
{"ok": true, "committed": true, "revision": 31,
 "changedBounds": [{"x": 10, "y": 24, "width": 6, "height": 6}]}
```

**示例：当前命令不支持回滚**

```jsonc
{"taskId": "task_cabin_1", "mode": "rollback-current"}
// →
{"error": {"code": "INVALID_ARGUMENT", "message": "该命令不支持回滚，请使用 after-current", "retryable": false}}
```

**为什么分两种**：`after-current` 永远安全（让正在写的那一下写完）；`rollback-current` 只有命令自己记录了逆补丁才行（我们的绘画命令都有，但计划批次不一定）。

---

### 6.5 绘画模块（PAINT）

#### 6.5.1 `draw` — 一支笔，五种画法

- **模块**：PAINT 绘画
- **kind**：write
- **状态**：⏳ 契约（M3）；底层五个函数已实现并有单测
- **功能**：画笔、橡皮、直线、矩形、椭圆，**一次调用 = 一个原子命令**，要么全成要么全不成。

**参数**

| 参数 | 类型 | 必填 | 取值 | 含义 |
| --- | --- | --- | --- | --- |
| `documentId` / `operationId` / `baseRevision` | — | ✅ | — | 标准信封 |
| `tool` | enum | ✅ | `brush` / `eraser` / `line` / `rect` / `ellipse` | 用哪种笔 |
| `points` | Point[] | ✅ | 1—4096 个 | 点序列。brush 是折线，line 取首尾，rect/ellipse 用两个对角点 |
| `color` | color | ⚠ | RGBA 或 hex | brush/line/rect/ellipse 必填；**eraser 忽略** |
| `size` | integer | ❌ | 1—16 | 笔尖边长，默认 1（只对 brush/eraser 有意义） |
| `layerId` | string | ❌ | — | 画在哪个图层；不传用活动图层 |
| `mode` | enum | ❌ | `fill` / `stroke` | 只对 rect/ellipse 生效，默认 `stroke` |

**点怎么用（关键）**

| tool | `points` 的含义 | 例子 |
| --- | --- | --- |
| `brush` | 折线，相邻点自动连线 | `[(2,3),(9,3),(9,8)]` 画出两段连着的线 |
| `eraser` | 同上，但把 alpha 擦成 0（保留 RGB） | 同 brush |
| `line` | 只用第一个点和最后一个点 | `[(2,3),(9,3)]` |
| `rect` | 两个点是对角，**包含右下端点** | `[(4,4),(11,11)]` 是 8×8 的框 |
| `ellipse` | 两个点定义外接矩形 | `[(0,0),(4,4)]` 是 5×5 的圆 |

**返回**：标准 `CommandResult`，`changedBounds` 是这次真正被改动的区域。

**示例 1：用画笔描一条曲线**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0041", "baseRevision": 19,
  "tool": "brush",
  "points": [{"x": 10, "y": 30}, {"x": 14, "y": 26}, {"x": 18, "y": 30}],
  "color": "#ef7d57", "size": 2, "layerId": "layer_0"
}
// →
{"ok": true, "committed": true, "revision": 20,
 "changedBounds": [{"x": 9, "y": 25, "width": 11, "height": 6}]}
```

**示例 2：画墙（实心矩形）**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0042", "baseRevision": 20,
  "tool": "rect", "mode": "fill",
  "points": [{"x": 12, "y": 28}, {"x": 51, "y": 55}],
  "color": "#ab5236"
}
```

**示例 3：画窗框（描边矩形，1 像素边）**

```jsonc
{
  "tool": "rect", "mode": "stroke",
  "points": [{"x": 24, "y": 34}, {"x": 33, "y": 41}],
  "color": "#ffcd75"
}
```

**示例 4：擦掉一条线**

```jsonc
{
  "tool": "eraser",
  "points": [{"x": 12, "y": 40}, {"x": 20, "y": 40}],
  "size": 3
}
```

擦除只把 alpha 置 0，不动 RGB；所以"擦完再画同色"是干净的，不会留下底色。

**示例 5：画圆（描边）**

```jsonc
{"tool": "ellipse", "mode": "stroke", "points": [{"x": 20, "y": 8}, {"x": 35, "y": 23}], "color": "#ffcd75"}
```

**示例 6：错误**

| 输入 | 结果 |
| --- | --- |
| `points: []` | `INVALID_ARGUMENT`（至少一个点） |
| `points: [{x:1.5,y:2}]` | `INVALID_ARGUMENT`（坐标必须是整数） |
| `tool: "brush"` 且 `color` 缺失 | `INVALID_ARGUMENT` |
| `size: 0` | `INVALID_ARGUMENT`（1—16） |
| 坐标跑到画布外 | **不报错**，越界部分被裁剪 |

**选区的隐形作用**：如果当前有活动选区，所有 `draw` 只写进选区内，外面一个像素都不动。这条是强约束，不需要你额外传参。

**写入语义是覆盖，不是混合**：用半透明颜色画，结果是**写入一个半透明像素**（覆盖原像素），不会与下层颜色混合。想要半透明效果，请用图层 `opacity`（`manage_layers`），那里才是合成阶段的不透明度。

---

#### 6.5.2 `fill_region` — 油漆桶

- **模块**：PAINT 绘画
- **kind**：write
- **状态**：⏳ 契约（M3）；内核 `floodFill` 已实现并测试
- **功能**：从起点向四周扩，把**颜色完全相同**的连通区域涂成新颜色。容差固定 0（差一个色阶都不算同色）。

**参数**

| 参数 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `documentId` / `operationId` / `baseRevision` | — | ✅ | 标准信封 |
| `x` | integer | ✅ | 种子点横坐标（可以是任何整数，越界则不做事） |
| `y` | integer | ✅ | 种子点纵坐标 |
| `color` | color | ✅ | 填充色 |
| `layerId` | string | ❌ | 目标图层，默认活动图层 |

**返回**：标准 `CommandResult`

**示例：铺满夜空**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0040", "baseRevision": 0,
  "x": 0, "y": 0, "color": "#0d122a"
}
// →
{"ok": true, "revision": 1, "changedBounds": [{"x": 0, "y": 0, "width": 64, "height": 64}]}
```

**示例：给封闭屋子填墙**

先画了矩形边框，再在内部点一下：

```jsonc
{"x": 30, "y": 40, "color": "#ab5236"}
```

结果只填内部，边框保持原色，外部不受影响。

**示例：无害但不产生版本**

```jsonc
{"x": 30, "y": 40, "color": "#ab5236"}   // 该区域本来就是这颜色
// →
{"ok": true, "committed": true, "revision": 20}   // revision 不变（没有实际像素变化）
```

这种情况返回 `patch: null`，不产生新版本、不发 `document.changed`。**不要把它当失败**。

**示例：被选区挡住**

有 12×12 选区时，从选区外点击 → 什么都不发生，`revision` 不变。

**易错点**：填充是 4 连通（上下左右），斜着不算连通。所以"用一条斜线围起来的区域"是拦不住的，会漏出去。要封闭必须画实心边框。

---

#### 6.5.3 `set_selection` — 圈一块地

- **模块**：PAINT 绘画
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：设置矩形选区，或清空选区。设置后，所有绘画只作用在选区内。

**参数**

| 参数 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `documentId` / `operationId` / `baseRevision` | — | ✅ | 标准信封 |
| `bounds` | Bounds \| null | ✅ | `{x,y,width,height}` 或 `null`（清除选区） |

**返回**：标准 `CommandResult`

**示例：只修窗户附近**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0050", "baseRevision": 20,
  "bounds": {"x": 22, "y": 32, "width": 14, "height": 12}
}
// →
{"ok": true, "revision": 21, "changedBounds": [{"x": 22, "y": 32, "width": 14, "height": 12}]}
```

**示例：取消选区**

```jsonc
{"documentId": "doc_7f3a2c", "operationId": "op-0051", "baseRevision": 21, "bounds": null}
```

**示例：边界越界**

```jsonc
{"bounds": {"x": 60, "y": 60, "width": 10, "height": 10}}
// →
{"error": {"code": "INVALID_ARGUMENT", "message": "选区边界必须位于文档内", "retryable": false}}
```

选区和画笔不同：**画笔越界是裁剪，选区越界是报错**。因为选区是一个确切的意图，含糊处理会让人困惑。

**注意**：设置/清除选区本身也产生新版本（`selection.changed` 事件），所以会推进 `revision`。

---

#### 6.5.4 `move_selection` — 搬动选区里的像素

- **模块**：PAINT 绘画
- **kind**：write
- **状态**：⏳ 契约（M3）；内核 `moveSelectionContent` 已实现并测试
- **功能**：把选区内的像素整体平移 `(dx, dy)`，**源区域清空为透明**。整体是一个命令，可撤销。

**参数**

| 参数 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `documentId` / `operationId` / `baseRevision` | — | ✅ | 标准信封 |
| `dx` | integer | ✅ | 横向偏移，可负（向左） |
| `dy` | integer | ✅ | 纵向偏移，可负（向上） |
| `layerId` | string | ❌ | 目标图层，默认活动图层 |

**返回**：标准 `CommandResult` + `selectionBounds`（移动后的选区位置）

**示例：把窗户往右挪两格**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0060", "baseRevision": 21,
  "dx": 2, "dy": 0
}
// →
{"ok": true, "revision": 22,
 "changedBounds": [{"x": 22, "y": 32, "width": 16, "height": 12}],
 "selectionBounds": {"x": 24, "y": 32, "width": 14, "height": 12}}
```

**示例：挪到画布外（被裁剪）**

```jsonc
{"dx": -30, "dy": 0}
// → selectionBounds 变窄，超出的部分直接丢失，不会回绕
```

**示例：没有选区**

```jsonc
{"dx": 1, "dy": 1}
// →
{"error": {"code": "INVALID_ARGUMENT", "message": "选区为空，无法移动内容", "retryable": false}}
```

**示例：偏移 0 不产生版本**

```jsonc
{"dx": 0, "dy": 0}
// → {"ok": true, "committed": true, "revision": 21}   // 无变化
```

**典型用法**：先 `set_selection` 圈住窗户 → `move_selection` 挪位 → 用 `draw` 把留下的透明洞补上墙色。

---

### 6.6 结构管理模块（STRUCT）

#### 6.6.1 `manage_layers` — 图层增删改排

- **模块**：STRUCT 结构管理
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：一个工具干七件事，用 `action` 区分。图层数组从**底到顶**，最多 16 层。

**参数**

| 参数 | 类型 | 必填 | 取值 | 含义 |
| --- | --- | --- | --- | --- |
| `documentId` / `operationId` / `baseRevision` | — | ✅ | — | 标准信封 |
| `action` | enum | ✅ | `add`/`remove`/`rename`/`reorder`/`set-visible`/`set-opacity`/`set-active` | 要做哪件事 |
| `layerId` | string | ⚠ | — | 目标图层；`add` 时可省略（自动生成） |
| `name` | string | ⚠ | 1—64 | `rename` 必填 |
| `visible` | boolean | ⚠ | — | `set-visible` 必填 |
| `opacity` | integer | ⚠ | 0—255 | `set-opacity` 必填 |
| `afterLayerId` | string \| null | ⚠ | — | `reorder` 必填：挪到哪层之后；`null` = 挪到最底 |

**返回**：标准 `CommandResult`

**示例：加一个"屋顶"图层，放在最上面**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0070", "baseRevision": 22,
  "action": "add", "name": "roof", "afterLayerId": "layer_0"
}
// →
{"ok": true, "revision": 23, "changedBounds": []}
```

**示例：把屋顶层挪到墙体下面**

```jsonc
{"action": "reorder", "layerId": "layer_1", "afterLayerId": null}
```

**示例：半透明阴影层**

```jsonc
{"action": "set-opacity", "layerId": "layer_1", "opacity": 128}
```

**示例：隐藏草稿层**

```jsonc
{"action": "set-visible", "layerId": "layer_2", "visible": false}
```

**示例：切换活动图层（之后不传 layerId 就画在这）**

```jsonc
{"action": "set-active", "layerId": "layer_1"}
```

**示例：错误**

| 输入 | 结果 | 原因 |
| --- | --- | --- |
| 已有 16 层再加 | `LIMIT_EXCEEDED`（期望）/ `INVALID_ARGUMENT` | 上限 16 |
| `action: "remove"` 删最后一层 | `INVALID_ARGUMENT` | 至少保留一个可恢复结构 |
| `set-opacity` 但 `opacity: 300` | `INVALID_ARGUMENT` | 0—255 |
| `reorder` 但 `layerId` 不存在 | `DOCUMENT_NOT_FOUND` 或 `INVALID_ARGUMENT` | 目标图层不存在 |

---

#### 6.6.2 `manage_palette` — 调色板

- **模块**：STRUCT 结构管理
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：增删改颜色条目、切换活动颜色。**改条目不会改已经画上去的像素**——这点和很多画图软件不同，必须记牢。

**参数**

| 参数 | 类型 | 必填 | 取值 | 含义 |
| --- | --- | --- | --- | --- |
| 标准信封 | — | ✅ | — | — |
| `action` | enum | ✅ | `add`/`remove`/`update`/`select` | 做什么 |
| `entryId` | string | ⚠ | — | 目标条目；`remove`/`update`/`select` 必填 |
| `color` | color | ⚠ | — | `add`/`update` 必填 |
| `index` | integer | ❌ | ≥0 | `add` 时插入位置，不传追加到末尾 |
| `name` | string | ❌ | 1—64 | 条目别名（`add`/`update`），便于人和 Agent 沟通 |

**返回**：标准 `CommandResult`

**示例：加一个"窗光"色**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0080", "baseRevision": 23,
  "action": "add", "color": "#ffcd75"
}
```

**示例：把第 3 个颜色改成更暗的砖**

```jsonc
{"action": "update", "entryId": "color_2", "color": "#8a3f28"}
```

**示例：选中它作为当前颜色**

```jsonc
{"action": "select", "entryId": "color_2"}
```

**示例：想"整体换色"怎么办**

用 `manage_palette` 改条目**不会**改像素。要让已画的内容换色，必须用 `replace_colors`（见 6.7.3）。

**示例：错误**

| 输入 | 结果 |
| --- | --- |
| 超过 256 条再 add | `LIMIT_EXCEEDED` |
| `update` 不存在 `entryId` | `INVALID_ARGUMENT` |
| `color` 写成 `"#zzzzzz"` | `INVALID_ARGUMENT` |

---

#### 6.6.3 `manage_semantic_nodes` — 给区域起名字

- **模块**：STRUCT 结构管理
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：记录"这块区域叫什么"。语义节点是**声明**，不是识别结果——只能记录你自己命名/用户命名/导入元数据，不许从像素推断。

**参数**

| 参数 | 类型 | 必填 | 取值 | 含义 |
| --- | --- | --- | --- | --- |
| 标准信封 | — | ✅ | — | — |
| `action` | enum | ✅ | `create`/`rename`/`delete` | 做什么 |
| `nodeId` | string | ⚠ | — | `rename`/`delete` 必填 |
| `name` | string | ⚠ | 1—64 | `create`/`rename` 必填 |
| `kind` | enum | ❌ | `named-object`/`pixel-region`/`unnamed-raster` | 默认 `named-object` |
| `bounds` | Bounds | ⚠ | — | `create` 必填，必须在画布内 |
| `layerIds` | string[] | ❌ | — | 关联图层，默认空 |

**返回**：标准 `CommandResult`

**示例：把刚画的小屋登记为对象**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0090", "baseRevision": 24,
  "action": "create", "name": "小屋", "kind": "named-object",
  "bounds": {"x": 12, "y": 20, "width": 40, "height": 36},
  "layerIds": ["layer_0", "layer_1"]
}
// →
{"ok": true, "revision": 25}
```

**示例：给窗户单独建节点**

```jsonc
{"action": "create", "name": "窗户", "kind": "pixel-region",
 "bounds": {"x": 24, "y": 34, "width": 10, "height": 8}}
```

**示例：改名**

```jsonc
{"action": "rename", "nodeId": "node_house", "name": "小木屋"}
```

**示例：删除**

```jsonc
{"action": "delete", "nodeId": "node_house"}
```

删除节点**不会**删掉像素——节点只是标注。

**示例：越界**

```jsonc
{"action": "create", "name": "天空", "bounds": {"x": 0, "y": 0, "width": 100, "height": 100}}
// → {"error": {"code": "INVALID_ARGUMENT", "message": "语义节点边界超出画布"}}
```

**为什么不自动识别**：像素画存在歧义，自动识别没有可靠准确率边界。宁可只有你明确声明的名字，也不要系统猜错以后当真。

---

### 6.7 历史模块（HIST）

#### 6.7.1 `undo` — 撤销

- **模块**：HIST 历史
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：撤销一个命令，或撤销一整个计划步骤。撤销本身产生**新版本**，历史不删除。

**参数**

| 参数 | 类型 | 必填 | 取值 | 含义 |
| --- | --- | --- | --- | --- |
| 标准信封 | — | ✅ | — | — |
| `target` | object | ✅ | `{"operationId": "..."}` 或 `{"stepId": "..."}` | 撤销目标。**二选一**：同时给或都不给都会报错 |

**返回**：标准 `CommandResult` + `completedUndoOperations?` + `remainingUndoOperations?`

**示例：撤销刚才那笔**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0300", "baseRevision": 25,
  "target": {"operationId": "op-0042"}
}
// →
{"ok": true, "committed": true, "revision": 26,
 "changedBounds": [{"x": 12, "y": 28, "width": 40, "height": 28}]}
```

**示例：撤销整个步骤（含 3 条命令）**

```jsonc
{"target": {"stepId": "s2"}}
// →
{"ok": true, "revision": 29,
 "completedUndoOperations": ["op-0043", "op-0042", "op-0041"]}
```

**示例：部分失败（不假装成功）**

```jsonc
{"target": {"stepId": "s2"}}
// →
{
  "ok": false, "committed": true, "error": {"code": "INTERNAL_ERROR", "message": "第 2 条逆命令失败"},
  "completedUndoOperations": ["op-0043"],
  "remainingUndoOperations": ["op-0042", "op-0041"]
}
```

**注意** `committed: true` 且 `ok: false`：确实改了一部分。此时**不能**对用户说"已全部撤销"。

**示例：撤销的不是自己的命令**

```jsonc
{"target": {"operationId": "user-op_8f2"}}
// → {"error": {"code": "INVALID_ARGUMENT", "message": "该命令由用户执行，Agent 无权撤销"}}
```

---

#### 6.7.2 `redo` — 重做

- **模块**：HIST 历史
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：把撤销掉的命令/步骤重新应用一遍，同样产生新版本。

**参数**：与 `undo` 完全相同（`target: {operationId}` 或 `{stepId}`）。

**返回**：标准 `CommandResult`

**示例**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0310", "baseRevision": 26,
  "target": {"operationId": "op-0042"}
}
// →
{"ok": true, "revision": 27, "changedBounds": [{"x": 12, "y": 28, "width": 40, "height": 28}]}
```

**示例：没有可重做的内容**

```jsonc
{"error": {"code": "INVALID_ARGUMENT", "message": "该命令未被撤销，无法重做"}}
```

**语义提醒**：撤销是"再发一条反向命令"，重做是"再发一条正向命令"。所以撤销后画了新东西，再重做可能得到和你预期不同的结果——版本已经变了。

---

#### 6.7.3 `replace_colors` — 批量换色

- **模块**：HIST 历史（批量修改，走同一套版本与撤销机制）
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：把满足条件的像素从 `from` 色替换成 `to` 色。这是**唯一**会批量改已画像素的颜色操作。

**参数**

| 参数 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| 标准信封 | — | ✅ | — |
| `from` | color | ✅ | 要被替换的颜色（精确匹配） |
| `to` | color | ✅ | 替换成的颜色 |
| `layerIds` | string[] | ❌ | 只在这些图层里替换；不传 = 所有可见图层 |
| `selectionOnly` | boolean | ❌ | `true` 时只替换选区内的像素 |

**返回**：标准 `CommandResult`

**示例：把砖红色墙统一调暗**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0320", "baseRevision": 27,
  "from": "#ab5236", "to": "#8a3f28"
}
// →
{"ok": true, "revision": 28, "changedBounds": [{"x": 12, "y": 28, "width": 40, "height": 28}]}
```

**示例：只改背景层**

```jsonc
{"from": "#0d122a", "to": "#05070f", "layerIds": ["layer_0"]}
```

**示例：只改选区内**

```jsonc
{"from": "#ffcd75", "to": "#ffe9a8", "selectionOnly": true}
```

**示例：没有匹配像素**

```jsonc
// revision 不变，changedBounds 为空
{"ok": true, "committed": true, "revision": 28, "changedBounds": []}
```

**和调色板的区别**：改调色板条目是改"颜色表"，改 `replace_colors` 是改"画布上的像素"。想要视觉上真的变色，用后者。

---

### 6.8 导入导出模块（IO）

#### 6.8.1 `import_png` — 把现有图拉进来

- **模块**：IO 导入导出
- **kind**：write
- **状态**：⏳ 契约（M2）
- **功能**：把受管工作区里的一张 PNG 读进来，作为新图层或新文档的像素来源。

**参数**

| 参数 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| 标准信封 | — | ✅ | — |
| `resourceUri` | string | ✅ | 1—512 字符，必须是白名单 URI（不允许 `file://` 或任意本地路径） |
| `asNewLayer` | boolean | ✅ | `true` 加图层；`false` 走新文档/替换语义 |

**返回**：标准 `CommandResult` + `layerId?`

**示例：导入为图层**

```jsonc
{
  "documentId": "doc_7f3a2c", "operationId": "op-0400", "baseRevision": 28,
  "resourceUri": "pixel-art://documents/doc_7f3a2c/revisions/0/exports/exp_import_1",
  "asNewLayer": true
}
// →
{"ok": true, "revision": 29, "layerId": "layer_3"}
```

**示例：路径穿越被拒**

```jsonc
{"resourceUri": "file:///C:/Users/me/secret.png", "asNewLayer": true}
// →
{"error": {"code": "INVALID_ARGUMENT", "message": "资源 URI 不在白名单内", "retryable": false}}
```

**语义规则**：导入的像素只变成 `unnamed-raster` / `pixel-region` 节点，**不会**自动识别成"房子""人物"。想让它有意义，后面用 `manage_semantic_nodes` 自己声明。

---

#### 6.8.2 `export_png` — 导出成图片

- **模块**：IO 导入导出
- **kind**：read（不产生文档版本）
- **状态**：⏳ 契约（M3）
- **功能**：把当前合成图写成 PNG，返回资源链接。

**参数**

| 参数 | 类型 | 必填 | 含义 |
| --- | --- | --- | --- |
| `documentId` | string | ✅ | 要导出的文档 |
| `revision` | integer | ❌ | 导出指定历史版本；不传 = 当前版本 |

**返回**：`{ documentId, revision, resourceUri, bytes }`

**示例**

```jsonc
{"documentId": "doc_7f3a2c"}
// →
{"documentId": "doc_7f3a2c", "revision": 29,
 "resourceUri": "pixel-art://documents/doc_7f3a2c/revisions/29/exports/exp_9a1f",
 "bytes": 8421}
```

**示例：图片编码失败**

```jsonc
{"error": {"code": "SNAPSHOT_UNAVAILABLE", "message": "PNG 编码失败", "retryable": true}}
```

**两条容易混淆的事实**：

1. 导出成功 ≠ 项目已保存。导出是独立文件，`save_document` 才是持久化文档。
2. 导出**不改变** `revision`，所以它不需要幂等信封；但它在磁盘上确实产生了文件。

---

## 7. 端到端剧本：画一座 64×64 的夜间小屋

把 23 个工具串起来，看真实使用节奏。这是"闭环节奏表"，不是必须严格照抄的流程。

| 步 | 调用 | 为什么 |
| --- | --- | --- |
| 1 | `get_capabilities` | 先确认能不能看图、限制多少 |
| 2 | `create_document`（64×64，夜空底色） | 建画布 |
| 3 | `acquire_edit_control` | 拿写权限 |
| 4 | `update_plan`（4 步） | 让用户看到计划 |
| 5 | `manage_layers` add（roof / wall） | 分好图层，方便后续只改某层 |
| 6 | `fill_region`(0,0) 夜空 | 铺底色 |
| 7 | `draw` rect fill 墙 | 主体 |
| 8 | `draw` line 两条斜边 + rect 屋顶 | 屋顶 |
| 9 | `set_selection` 窗户区域 → `draw` rect 窗框 + fill 窗光 | 局部细节，用选区限制范围 |
| 10 | `get_observation`（scales [1,"fit"]） | 看整体是否走形 |
| 11 | `manage_semantic_nodes` create "小屋" | 给主要区域命名，方便后面引用 |
| 12 | `update_plan` s1/s2/s3 标完成 | 进度可见 |
| 13 | 用户点"接管" → 收到 `LEASE_LOST` | 立即停手 |
| 14 | 用户改完交还 → `get_events(afterSeq)` | 读取用户改了什么 |
| 15 | `acquire_edit_control` 再来 | 续作 |
| 16 | `draw` / `replace_colors` 调整 | 顺着用户的修改继续 |
| 17 | `export_png` | 出图给用户看 |
| 18 | `release_edit_control` | 让出 |
| 19 | `save_document` | 落盘 |
| 20 | `close_document` | 收尾 |

对应 JSON 片段（节选）：

```jsonc
// 步 3
{"documentId": "doc_7f3a2c", "operationId": "op-0010", "baseRevision": 0}
// 步 7
{"documentId": "doc_7f3a2c", "operationId": "op-0042", "baseRevision": 2,
 "tool": "rect", "mode": "fill",
 "points": [{"x": 12, "y": 28}, {"x": 51, "y": 55}], "color": "#ab5236"}
// 步 17
{"documentId": "doc_7f3a2c"}
```

---

## 8. 参数速查

### 8.1 出现了很多次的两个类型

```jsonc
// Bounds：矩形区域，右下端点算在内
{"x": 12, "y": 28, "width": 40, "height": 28}
// → 覆盖 x ∈ [12, 51]，y ∈ [28, 55]，共 40×28 像素

// Point：一个点，整数，允许越界（写命令自动裁剪）
{"x": 30, "y": 40}
```

### 8.2 各参数的取值范围

| 参数 | 范围 | 出现在 |
| --- | --- | --- |
| `documentId` / `operationId` / `planId` / `taskId` / `nodeId` | 1—64 字符 | 几乎所有 |
| `width` / `height` | 1—512 | `create_document` |
| `baseRevision` / `revision` | ≥ 0 整数 | 几乎所有 |
| `opacity` | 0—255 | `manage_layers` |
| `size`（笔尖） | 1—16 | `draw` |
| `points` | 1—4096 个 | `draw` |
| `treeDepth` | 1—12（默认 4） | `get_observation` |
| `scales` | 最多 3 个，取值 1/2/4/8/fit | `get_observation` |
| `limit`（事件） | 1—200（默认 50） | `get_events` |
| `waitMs` | 0—30000 | `acquire_edit_control` |
| `steps` | 1—32 个 | `update_plan` |
| `goal` / `title` | 1—512 字符 | `update_plan` |
| `name`（图层/节点） | 1—64 字符 | `manage_layers`、`manage_semantic_nodes` |
| `palette` | ≤ 256 项 | `create_document` |

### 8.3 不需要信封的工具（只需 `documentId` 或什么都不需要）

`get_capabilities`（无）、`open_document`（`projectId`）、`get_observation`（`documentId`）、`get_events`（`documentId`）、`export_png`（`documentId`）、`close_document`（`documentId` + 可选 `operationId`）。

---

## 9. 常见误用与正确做法

| 误用 | 后果 | 正确做法 |
| --- | --- | --- |
| 不调 `get_capabilities` 就开始画 | 可能对纯文本模型说"我看过图" | 先探测，`structured-fallback` 时只做结构判断 |
| 不拿编辑权直接 `draw` | `INVALID_ARGUMENT` / `LEASE_HELD` | 先 `acquire_edit_control` |
| 超时后换个 `operationId` 重画 | 同一笔被画两遍 | 用**原 ID** 重发，靠幂等去重 |
| 一直用同一个 `operationId` 做不同操作 | `IDEMPOTENT_MISMATCH` | 每个操作一个新 ID |
| 改调色板想让画面变色 | 像素没变 | 用 `replace_colors` |
| 命令失败却把步骤标 `completed` | 骗用户 | 只在全部提交成功时标完成 |
| 忽略 `committed` 只看 `ok` | 重试策略错 | `ok=false` 且 `committed=false` 才可安全重试 |
| 画完不观察 | 盲画，构图走形 | 每 3—5 笔 `get_observation` 一次 |
| 用户接管后继续写 | 持续 `LEASE_LOST` | 收到即停，等交还后 `get_events` 补读 |
| 用一条斜线当边界做填充 | 油漆桶漏满全屏 | 边框必须实心闭合 |

---

## 10. 契约现状

这份文档描述的是**已冻结的契约**，不是已上线的服务。当前状态：

| 部分 | 状态 |
| --- | --- |
| 23 个工具的 Schema、JSON Schema 快照、错误码集合、资源 URI 校验 | ✅ 已实现，有单测（106 个测试全绿） |
| 内核绘画能力（brush/eraser/line/rect/ellipse/fill/selection/move/合成/逆补丁） | ✅ 已实现 |
| 命令层（幂等、版本、编辑权、历史、持久化） | ⏳ M2 |
| MCP 服务、`structuredContent` 封装、图片内容块、`resources/read` | ⏳ M3 |

**2026-12-02 已决策并落地**：

1. 错误分层：**协议层只判结构**（类型/枚举/必填/字符串长度），容量（512、16、256、4096…）一律交给应用/领域层，统一返回 `LIMIT_EXCEEDED`；同时所有工具顶层参数改为 `.strict()`，未知参数直接报错，杜绝"接受但静默不生效"。详见 [responsibility-and-errors.md](responsibility-and-errors.md)。
2. `selectionMode: add/subtract` **从契约删除**，选区语义只保留 `replace`。
3. `undo/redo` 统一为 `target: {"operationId": ...}` 或 `{"stepId": ...}`；内核层的 `(kind, id)` 组合由应用层翻译，不再出现在 wire format。

**仍未定**：编辑权的用户空闲自动释放策略（释放给谁、何时开始倒计时），见 [responsibility-and-errors.md](responsibility-and-errors.md) §4.3 的 D1/D2/D3 三个待拍板项。
