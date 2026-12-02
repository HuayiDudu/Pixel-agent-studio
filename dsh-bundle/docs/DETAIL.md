# 像素画工作室（Pixel Agent Studio）

把本机的 PAS 核心接到 DeepSeek Harness：Agent 通过 23 个 MCP 工具绘制、观察和导出像素画，人能通过同一核心的 Web 画布观察与接管。

## 启动

```bash
# 在仓库根目录执行（token 从 .pas-token 读取，需要与 bundle 配置一致）
node --import ./tools/ts-resolve.mjs apps/core/src/main.ts --workspace . --port 38127
```

核心只绑定 `127.0.0.1`。启动后：

- MCP 端点：`http://127.0.0.1:38127/mcp`（`Authorization: Bearer <token>`）
- Web 画布：启动日志里打印的 `http://127.0.0.1:38127/?token=…`

## 典型用法

1. `get_capabilities` — 确认协议版本与视觉能力（`visual.mode`）。
2. `create_document`（如 64×64）→ 拿到 `documentId`。
3. `acquire_edit_control` — 写入前必须持有编辑权，否则 `LEASE_HELD`。
4. `draw` / `fill_region` / `set_selection` / `move_selection` / `manage_layers` … — 每条都带 `operationId` 与 `baseRevision`。
5. `get_observation`（`scales: [1, "fit"]`）— 同时拿到感知树与 PNG；图片内联为内容块。
6. `export_png` → `resources/read` 取回最终文件。
7. `release_edit_control` — 把控制权交还用户。

## 行为要点

- **单写入者**：用户与 Agent 交替编辑；用户接管后，Agent 旧租约的写入返回 `LEASE_HELD` / `LEASE_LOST`。
- **幂等**：同一 `operationId` 重复调用返回首次结果；同 ID 不同参数返回 `IDEMPOTENT_MISMATCH`。
- **版本**：`baseRevision` 必须等于当前版本，否则 `REVISION_CONFLICT`，先重新观察。
- **撤销**：`undo` 支持按 `operationId` 或计划步骤 `stepId`，每次撤销产生新版本。
- **确定性**：整数像素算法 + 最近邻缩放，同一命令序列得到同一像素哈希。

## 已知限制

- 图片能否进入模型上下文取决于当前模型与宿主附件开关；不能时会退化为结构化观察（`visual.mode = structured-fallback`）。
- `import_png` 只接受本核心生成的资源 URI（`pixel-art://…/views|exports/…`）；外部图片请用 Web 页面的「导入 PNG」。
- 计划与任务状态不持久化：核心重启后计划清空，步骤级撤销只对当前进程有效。
- Web 画布是首版最小实现，不提供逐帧动画、Tilemap 或多用户协作。
