---
name: pixel-art
description: 用 Pixel Agent Studio（PAS）的 21 个 mcp__pixel__ 工具在本机像素画布上作画，并把画布导出成 PNG。用户要画、改、评、导出像素画、精灵图、sprite、图标或像素场景，或 mcp__pixel__ 工具返回错误码需要排查时使用。
whenToUse: 用户提到像素画、sprite、像素图标、像素风场景或角色；或上一轮画过但还没导出 PNG，需要接着改同一张画布。
---

# 像素画：用 PAS 画出能直接交付的图

## 0. 先记住三句话

1. **不导出等于没画。** 画布只活在核心内存里，进程结束、`close_document`、重启都会丢；保留画面的唯一方式是 `export_png` 指定目录。
2. **改像素或结构要先拿编辑权。** `draw`、`fill_region`、选区、图层、调色板、换色、导入、撤销都要求 `acquire_edit_control` 先成功，否则 `LEASE_HELD`；计划、任务、编辑权本身、新建与关闭文档不走这条路径。
3. **这些命令每次都要报当前版本。** `baseRevision` 必须等于当前 `revision`，否则 `REVISION_CONFLICT`；写完先看返回的新 `revision`，再发下一条。

## 1. 这个插件是什么

| 项 | 事实 |
| --- | --- |
| 形态 | 本机核心进程（Node）+ MCP 工具面 + 可选 Web 画布 |
| 传输 | Streamable HTTP，`http://127.0.0.1:<port>/mcp`，只绑回环地址 |
| 鉴权 | `Authorization: Bearer <token>`，token 在数据目录的 `.pas-token`（`0600`） |
| 工具 | 21 个，工具名前缀 `mcp__pixel__`（`serverName=pixel`） |
| 画布 | 边长 1—512 的整数像素；Web 启动默认新建 64×64 |
| 图层 | 最多 16 层，数组从底到顶；默认 1 层 `Layer 0`（透明） |
| 调色板 | 默认 16 色固定色表，最多 256 条 |
| 笔尖 | `size` 1—16，默认 1 |
| 持久化 | **无**。除导出 PNG 外不落盘；只有 token 与连接配置写磁盘 |
| 人在回路 | Web 画布与 Agent 共用同一份内存文档，用户可随时接管、手改、撤销 |

启动与接入（用户环境侧，Agent 不必执行）：

```bash
pnpm install    # 生成 plugins/pas-mcp/cordis.patch.yml（含本机 token）
pnpm start      # 启动核心，日志打印 MCP 地址与 Web 画布地址
```

工具没出现、或所有调用都 401 时，不要重试画图，先按 §8 排查连接。

## 2. 全局约定

**坐标**：一律整数像素，原点左上，x 向右、y 向下。`Point = {x,y}`；`Bounds = {x,y,width,height}`，**右下端点算在区域内**（`{x:4,y:4,width:8,height:8}` 覆盖 x∈[4,11]）。

**颜色**：`"#rgb"`、`"#rrggbb"`、`"#rrggbbaa"`（省略 alpha 视为不透明）或 `{r,g,b,a}`，各分量 0—255。写入是**覆盖**，不与下层混合：半透明颜色写进去就是半透明像素，不会和下面的图层混色；要整体透明请用图层 `opacity`。

**写入信封**：`documentId` + `operationId` + `baseRevision`。`operationId` 由你生成，每次操作换一个新的；同一 ID 重复提交同参数会返回首次结果（幂等），换参数则 `IDEMPOTENT_MISMATCH`。

**返回值**（所有写工具同形）：

```jsonc
{ "ok": true, "documentId": "doc_…", "operationId": "op-7",
  "committed": true, "baseRevision": 12, "revision": 13,
  "changedBounds": [{ "x": 8, "y": 20, "width": 40, "height": 28 }] }
```

- `ok` = 命令是否被接受；`committed` = 文档是否真的变了。**两者独立**。
- `committed: false` 且 `ok: true` 表示"没有实际变化"（例如填充区域本来就是该颜色），不是失败，不要重试。
- 失败时给出机器错误 `{ code, message, retryable, details? }`：写命令放在 `CommandResult.error` 里，参数、资源、连接类失败直接就是该对象。处置见 §7。

**版本推进规则**：改像素或文档结构的命令（`draw`、`fill_region`、`set_selection`、`move_selection`、`manage_*`、`replace_colors`、`import_png`、`undo`、`redo`）各推进 1 个版本。`update_plan` 与 `cancel_task` 不进命令流水线：不改版本，也不校验 `baseRevision` 与编辑权，用户持有编辑权时同样可以更新计划。所以长序列里不要复用同一个 `baseRevision`。

## 3. 标准绘画流程

| 步 | 调用 | 校验点 |
| --- | --- | --- |
| 1 | `get_capabilities` | 记下 `limits` 与 `visual.mode`；后者决定你能不能"看图评价" |
| 2 | `create_document` | 只传 `operationId`，不传 `baseRevision`；返回的 `revision` 初始为 0 |
| 3 | `acquire_edit_control` | `granted: true` 才能继续；`LEASE_HELD` 时带 `waitMs` 重试或等用户交还 |
| 4 | `update_plan` | 可选但推荐：把接下来的步骤写成 3—6 条计划，用户能看到进度；不改版本 |
| 5 | 铺底 → 分图层 → 造型 → 细节 | 见 §5；每次写入用上一条的 `revision` 作 `baseRevision` |
| 6 | `get_observation` | 每 3—5 笔或每完成一个阶段看一次；`scales: [1,"fit"]` |
| 7 | `export_png` → `release_edit_control` → `close_document` | 导出给绝对目录（相对路径按核心进程 cwd 解析）；关文档即丢弃 |

最小可跑序列（`rev` 随每次真正改动递增，示例中按实际返回值替换）：

```jsonc
// 1 建画布：64×64，夜空底色，先用 6 色灰阶调色板
{"operationId":"op-1","width":64,"height":64,"background":"#0d122a",
 "palette":["#0d122a","#1e1e28","#5f574e","#999da4","#ffcd75","#fff1e8"]}
// → {"documentId":"doc_ab12","revision":0,...}

// 2 取编辑权
{"documentId":"doc_ab12","operationId":"op-2","baseRevision":0}
// → {"granted":true,"lease":{"holder":"agent","generation":1,"state":"writing"}}

// 3 铺地：实心矩形（含右下端点）
{"documentId":"doc_ab12","operationId":"op-3","baseRevision":0,
 "tool":"rect","mode":"fill","points":[{"x":0,"y":44},{"x":63,"y":63}],"color":"#1e1e28"}
// → {"ok":true,"committed":true,"revision":1,...}

// 4 观察，确认构图
{"documentId":"doc_ab12","scales":[1,"fit"]}

// 5 导出（给绝对目录，通常是工作区）
{"documentId":"doc_ab12","directory":"<工作区绝对路径>/out"}
// → {"revision":1,"resourceUri":"…","bytes":521}
```

## 4. 21 个工具速查

| 模块 | 工具 | 用途 | 关键参数 | 信封 |
| --- | --- | --- | --- | --- |
| 能力 | `get_capabilities` | 协议版本、限制、能否看图 | 无 | 无 |
| 文档 | `create_document` | 新建画布 | `width`/`height`、`background`、`palette`、`layerName` | 仅 `operationId` |
| 文档 | `close_document` | 关闭并丢弃文档 | `documentId` | 无 |
| 观察 | `get_observation` | 结构树 + PNG 视图 + 诊断 | `scales`（≤3，`1/2/4/8/"fit"`）、`region`、`layerIds`、`treeDepth`、`inlineImages` | 无 |
| 观察 | `get_events` | 增量读事件（用户改了什么） | `afterSeq`、`limit`（≤200） | 无 |
| 编辑权 | `acquire_edit_control` | 取写入权 | `waitMs`（≤30000） | 要 |
| 编辑权 | `release_edit_control` | 交还写入权 | — | 要 |
| 计划 | `update_plan` | 建/改计划步骤 | `planId`、`goal`、`steps`（≤32）、`currentStepId` | 要 |
| 计划 | `cancel_task` | 中止后续命令 | `taskId`、`mode`（`after-current` 可用） | 要 |
| 绘画 | `draw` | 画笔/橡皮/直线/矩形/椭圆 | `tool`、`points`（≤4096）、`color`、`size`、`mode` | 要 |
| 绘画 | `fill_region` | 油漆桶（4 连通、容差 0） | `x`、`y`、`color` | 要 |
| 绘画 | `set_selection` | 设矩形选区 / `null` 清除 | `bounds` | 要 |
| 绘画 | `move_selection` | 平移选区内像素 | `dx`、`dy` | 要 |
| 结构 | `manage_layers` | 增删改名排序显隐透明度活动层 | `action` + 对应参数 | 要 |
| 结构 | `manage_palette` | 增删改选色板条目 | `action` + `entryId`/`color` | 要 |
| 结构 | `replace_colors` | 批量把 A 色换成 B 色 | `from`、`to`、`layerIds`、`selectionOnly` | 要 |
| 结构 | `manage_semantic_nodes` | 给区域命名（不做识别） | `action`、`name`、`bounds`、`layerIds` | 要 |
| 历史 | `undo` | 撤销某条命令或某个步骤 | `target`：`{operationId}` 或 `{stepId}` | 要 |
| 历史 | `redo` | 重做某条命令或某个步骤 | 同上 | 要 |
| IO | `import_png` | 把受管资源导入为图层/覆盖 | `resourceUri`、`asNewLayer` | 要 |
| IO | `export_png` | 合成图写 PNG 到目录 | `directory`（必填） | 无 |

「信封」列表示契约要求填 `documentId` + `operationId` + `baseRevision`；是否校验由命令决定：像素与结构命令校验版本和编辑权，`update_plan`/`cancel_task` 两者都不校验。

`draw` 的 `points` 语义：`brush`/`eraser` 是折线（相邻点自动连线）；`line` 只用首尾两点；`rect`/`ellipse` 用两个对角点，`mode` 取 `stroke`（默认）或 `fill`。`eraser` 忽略 `color`，只把 alpha 置 0。

## 5. 怎么画才好看

**定尺寸。** 16/32 练造型，64 做头像与道具，128 以上做场景。所有主体留 1px 内边距，不要贴边——贴边的像素在缩放与导出时最容易看起来被切掉。

**先定调色板，再动笔。** 不传 `palette` 时 `create_document` 给一组 16 色固定色表，可直接当起点用：

| 用途 | 色值 |
| --- | --- |
| 黑 / 深底 | `#000000` / `#1d2b53` |
| 灰阶 | `#5f574e` `#999da4` `#2c2c3c` `#1e1e28` |
| 暖色 | `#ab5236` `#ef7d57` `#df712b` `#ffcd75` `#7e2553` |
| 冷色 | `#2966ff` `#4d9be8` `#008751` `#3e894a` |
| 亮白 | `#fff1e8` |

表外颜色当然能用，但每多一色画面就更容易散。每个物体只用 3 阶（暗面/固有色/亮面），全局控制在 8—12 色：颜色越少越"干净"，色阶越多越像低分辨率照片。要换整体配色时用 `replace_colors` 做映射，不要逐个物体重画。

**先轮廓，后填色。** 用 1px 深色（`#1e1e28` 或纯黑）勾外形，再用 `fill_region` 或 `draw` 的 `rect` + `mode:"fill"` 填内部。`fill_region` 是 4 连通、容差 0：边框必须**实心闭合**，一条斜线是拦不住填充的，会漏满整张画布。

**光照只认一个方向。** 选左上或正上方作为光源，亮面永远朝该方向，暗面永远在反侧；高光只点 1—2 个像素，不要整条描边。

**用抖动代替渐变。** 两色棋盘交错（`#1d2b53` 与 `#2c2c3c`）做天空、地面过渡；大面积渐变在像素画里没有位置。

**工具分工。**

| 要做的事 | 用 |
| --- | --- |
| 铺大色块、地平线、墙体 | `draw` + `rect` + `mode:"fill"` |
| 圆形、眼睛、天空球 | `draw` + `ellipse`（`fill` 或 `stroke`） |
| 斜边、屋顶、树枝 | `draw` + `line` |
| 封闭区域上色 | `fill_region`（确认边框闭合） |
| 单像素修边、点高光 | `draw` + `brush`，`size: 1` |
| 擦掉多余像素 | `draw` + `eraser` |
| 挪动整块元素 | `set_selection` → `move_selection` |
| 整体换色 | `replace_colors` |

**对称靠算，不靠眼。** 画布宽 `W` 时，`x` 的镜像点是 `W-1-x`。逐点算出来比目测准，也便于用同一组坐标批量发 `brush`。

**图层按职责分。** 背景 / 主体 / 细节 / 高光各一层；阴影用 `manage_layers action:"set-opacity"`（0—255）压在主体下，而不是在半透明像素上叠色。需要只改某层时传 `layerId`，不要全局重画。

**画完再看。** 每 3—5 笔或每完成一个阶段调一次 `get_observation`，`scales:[1,"fit"]` 同时看原始像素与放大整体；只改局部时用 `region` 缩小视图省上下文。

**不要在像素画上做抗锯齿。** 工具没有羽化、模糊和抗锯齿：所有边缘就是硬边。半透明像素只在"确实要透"的地方用，且要知道它是覆盖写入。

## 6. 操作陷阱

| 现象 | 原因 | 正确做法 |
| --- | --- | --- |
| `LEASE_HELD`：无人持有编辑权 | 没先 `acquire_edit_control` | 先取权，再写 |
| `REVISION_CONFLICT` | 复用了旧 `baseRevision` | `get_observation` 取新版本，换新 `operationId` 重发 |
| `IDEMPOTENT_MISMATCH` | 同一 `operationId` 换了参数 | 每个操作一个新 ID |
| 超时后画了两遍 | 换新 ID 重画了同一笔 | 用**原** `operationId` 重发，靠幂等去重 |
| `INVALID_ARGUMENT`：参数校验失败 | 传了契约外字段（顶层参数是 strict 的） | 只传工具声明的字段 |
| 半透明色没混出下层颜色 | 写入是覆盖不是混合 | 用图层 `opacity` |
| 改了调色板但画面没变 | 调色板只是色表 | 用 `replace_colors` 改像素 |
| 填充漏满全屏 | 边框有缺口 / 用斜线当边界 | 画实心闭合边框再填 |
| 选区报"超出画布范围" | 选区越界是**报错**，画笔越界只是裁剪 | 先把 `bounds` 夹到画布内 |
| `draw` 报"没有活动图层" | 图层被删光或活动层为空 | `manage_layers action:"add"` 或 `set-active` |
| 关闭后再调用报 `DOCUMENT_NOT_FOUND` | 文档已丢弃 | 重新 `create_document`（画作无法恢复） |
| 用户接管后仍报 `LEASE_LOST` | 编辑权 generation 已换代 | 立即停手，等交还后重新取权 |
| `import_png` 报资源不在白名单 | 传了 `file://` 或本地路径 | 只接受本核心内存里的资源 URI |
| 导入报尺寸不一致 | 导入固定按原尺寸，不缩放 | 先导入到同尺寸画布，或先在外部裁好 |
| `undo` 传 `stepId` 报"没有可撤销的命令" | 该步骤没有登记过命令 | 用 `target.operationId` 精确撤销，或先 `update_plan` 把 `currentStepId` 指到该步骤再画 |
| `cancel_task` 用 `rollback-current` 报错 | 当前提交是同步原子命令，无可回滚在途命令 | 用 `after-current` |
| 中止任务后画布写入都报 `COMMAND_CANCELLED` | 中止标志未解除 | 提交一次 `update_plan`（新计划）即可继续写 |

## 7. 错误码与处置

| 错误码 | 含义 | 典型触发 | 处置 | 可重试 |
| --- | --- | --- | --- | --- |
| `INVALID_ARGUMENT` | 参数或领域规则不满足 | 坐标非整数、选区越界、缺必填项、未知字段、图层不存在 | 按 `message`/`details.issues` 改参数，换新 `operationId` | 否 |
| `DOCUMENT_NOT_FOUND` | 文档不存在或已关闭 | 核心重启、`close_document` 之后 | 重新 `create_document`；内存文档无法找回 | 否 |
| `REVISION_CONFLICT` | `baseRevision` 已过期 | 期间有别的写入（含用户手改） | `get_observation` 取新版本，换新 ID 重发原操作 | 是 |
| `LEASE_HELD` | 编辑权不在你手上 | 未取权，或用户正在写 | `acquire_edit_control`（可带 `waitMs`），或等用户交还 | 是 |
| `LEASE_LOST` | 你持有的编辑权已换代 | 用户点"接管"、文档关闭 | 立即停手；重新 `acquire_edit_control` 后再写 | 否 |
| `IDEMPOTENT_MISMATCH` | 同 ID 不同参数 | 复用了 `operationId` | 换新 `operationId` | 否 |
| `EVENT_GAP` | 事件游标已被压缩 | `afterSeq` 太旧 | 放弃增量，`get_observation` 全量重读，游标重置 | 否 |
| `LIMIT_EXCEEDED` | 超出容量 | 画布 >512、图层 >16、`size` >16、`points` >4096、`scales` >3、`waitMs` >30000、步骤 >32 | 缩小请求；`details` 里有 `max` | 否 |
| `COMMAND_CANCELLED` | 任务已中止，Agent 的写入被拒 | `cancel_task` 之后 | 提交新 `update_plan` 解除中止，再继续画 | 是 |
| `SNAPSHOT_UNAVAILABLE` | PNG 生成失败 | 视图或导出编码失败 | 用 `tree`/`stats` 继续判断，稍后重试观察或导出 | 是 |
| `VISUAL_UNSUPPORTED` | 当前模型不能读图 | `visual.mode = "structured-fallback"` | 只用结构与统计判断；**不要声称看过图** | 否 |
| `STORAGE_WRITE_FAILED` | 磁盘写入失败 | 导出目录不存在、无权限、磁盘满 | 换可写目录或释放空间后重试 | 是 |
| `RECOVERY_REQUIRED` | 状态需先恢复 | 内部状态不一致 | 停止写入并告知用户；重启核心后重画（无持久层） | 否 |
| `INTERNAL_ERROR` | 未分类异常 | 实现缺陷 | 看 `committed`：`false` 可换 ID 重试；`true` 先观察再决定 | 否 |

## 8. 症状排查

| 症状 | 先查 | 处置 |
| --- | --- | --- |
| 会话里没有 `mcp__pixel__*` 工具 | 核心是否在跑、插件是否启用 | `pnpm start`；在 Plugins 里启用本 bundle；重启 DSH 读新配置 |
| 每个调用都 401 | 插件里的 token 与核心是否一致 | `pnpm setup`（或 `pnpm start`）重新生成连接配置，再重启 DSH |
| 观察结果没有 `views` | `inlineImages`、`diagnostics` | 关掉内联就只剩 `resourceUri`；有 `SNAPSHOT_UNAVAILABLE` 就等一会再看 |
| 只能拿到结构、没有图 | `visual.mode` | `structured-fallback` 时用 `tree`、`changedBounds`、区域统计判断，不要臆测画面 |
| 重启后原 `documentId` 全部失效 | 内存文档不持久 | 没有恢复手段；重新画并尽早 `export_png` |
| 导出成功但找不到文件 | `export_png` 的 `directory` | 文件名为 `<documentId>-rev<revision>-<时间戳>.png`，落在给定目录 |

## 9. 交付前清单

- [ ] `export_png` 成功，`bytes > 0`，目录在工作区内。
- [ ] 导出用的 `revision` 与最后一次确认过的画面一致（导出后再改，需要重导）。
- [ ] 图层命名能看懂（`bg` / `subject` / `detail` / `highlight`），没有留空壳图层。
- [ ] 主要区域用 `manage_semantic_nodes` 命名过，便于下一轮按名字改。
- [ ] `release_edit_control` 已调用，用户能接手手改。
- [ ] 回复里写明导出路径与画布尺寸；没说过的画面细节不要描述。
