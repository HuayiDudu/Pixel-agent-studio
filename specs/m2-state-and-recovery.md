# M2 状态与恢复：实现记录

> **2026-12 变更**：文件持久化与崩溃恢复已按需求移除。`packages/persistence` 删除，文档只存在于进程内存；核心关闭即丢失，保留画面靠 `export_png(directory)`。下文关于快照/日志/恢复的段落是历史实现记录，不再对应当前代码。

本文记录 M2 落地的**决策、边界与已知缺口**。契约层面的事实见 [mcp-tools-and-contracts.md](mcp-tools-and-contracts.md)，分层与错误归属见 [responsibility-and-errors.md](responsibility-and-errors.md)；本文只回答"代码现在到底怎么做的、为什么"。

代码落点：

| 关注点 | 位置 |
| --- | --- |
| 唯一写入入口 | `packages/application/src/service.ts`（`createDocumentService`） |
| 会话与版本 | `packages/application/src/session.ts` |
| 编辑权状态机 | `packages/application/src/lease-manager.ts` |
| 幂等表 | `packages/application/src/idempotency.ts` |
| 历史 / 逆补丁 | `packages/application/src/history.ts` + `commands/undo.ts` |
| 命令处理器 | `packages/application/src/commands/{paint,structure,shared}.ts` |
| 持久化与恢复 | ~~`packages/persistence`~~（已删除，文档仅内存） |

---

## 1. 一次命令的固定顺序

```
取会话(DOCUMENT_NOT_FOUND)
  → 幂等重放(IDEMPOTENT_MISMATCH)
  → baseRevision(REVISION_CONFLICT)
  → 编辑权(LEASE_HELD / LEASE_LOST)
  → 命令处理器：领域/内核校验 + 写入(INVALID_ARGUMENT / LIMIT_EXCEEDED)
  → 提交 revision、记历史、分配 seq
  → 发事件
  → 追日志(STORAGE_WRITE_FAILED，不回滚)
  → 记幂等结果
```

三处与文档字面顺序不同的地方，都是有意为之：

1. **幂等重放在最前**。重放的目的就是"什么都别再检查"，否则同一请求在版本推进后会被误判为冲突。
2. **编辑权在 baseRevision 之后**。两者都失败时优先告诉调用方"版本过期"，它必须先观察再谈编辑权。
3. **日志在事件之后**。UI 看到的状态必须与内存一致；磁盘失败不能让已经生效的像素回退。

同一文档的 `submit` 走 Promise 队列串行（`serial()`），因此并发提交会自然退化成"前一个成功、后一个 `REVISION_CONFLICT`"，不会出现两个写入者。

## 2. 版本与序号

- `revision`：只由 `DocumentSession.commit()` 递增，且强制 `next = current + 1`，杜绝跳号。
- `seq`：事件序号，**每条已提交命令至少占一个**，与 revision 分离。即使没有事件订阅者也会分配，否则日志文件名会互相覆盖（本轮修掉的一个真实缺陷）。
- 无操作命令（填充同色、擦除空气、选区未变化）：`ok=true, committed=false, revision` 不变，不发事件、不写日志、不产生撤销记录。

## 3. 幂等

| 情况 | 结果 |
| --- | --- |
| 同 `operationId` + 同命令名 + 同参数 | 原样返回首次 `CommandResult`（含当时失败的那个结果） |
| 同 `operationId` + 不同参数/不同命令 | `IDEMPOTENT_MISMATCH` |
| 表内不存在 | 正常执行 |

指纹 = `命令名 + 参数稳定 JSON 的 FNV-1a`。表容量 1024，超出淘汰最旧；**不持久化**（重启后旧 ID 可再执行一次）。这是已知缺口：需要跨重启幂等时必须把表落到日志里，代价是额外的读取与 GC。

失败结果也会被记住：`committed:true` + `STORAGE_WRITE_FAILED` 的命令重放时返回同一个失败结果，避免"重试一次又画一遍"。

## 4. 编辑权（D1 / D2 / D3）

实现按 [responsibility-and-errors.md §4](responsibility-and-errors.md) 的结论：

- D1：空闲超时释放到 `idle`，不直接给 Agent；释放后 Agent 必须重新 `acquire`。
- D2：只有 Agent 的 acquire 被 `LEASE_HELD` 挡住时才启动倒计时（`pendingAgent`），无等待方时不跑纯定时。
- D3：只有通过编辑权检查的写命令才调用 `touchActivity`；视图操作走不到这里。

两个实现细节：

1. **`checkWrite(documentId, actor)` 不再接收 generation**。generation 由 `acquire` 时记在每个 actor 名下，写入时与当前值比较。好处是 wire 契约不必新增字段（信封仍是 `documentId + operationId + baseRevision`），`LEASE_LOST` 依然可判定。
2. **`tick(now)` 显式驱动倒计时**，不用 `setTimeout`。状态机因此可重放、可在测试里精确推进；L1（M3）用一个定时循环调用它并转发 `lease.changed` 事件。

M2 的提交是同步原子命令，所以"当前原子命令完成后再交接"等价于"下一次写入前交接"：用户在 Agent 持有时 `acquire` 会立即拿到编辑权（reason `handoff`）。

## 5. 历史与撤销

| 命令类型 | 历史里存什么 | 撤销恢复什么 |
| --- | --- | --- |
| 像素命令（draw / fill / move_selection / replace_colors） | 每个受影响图层的脏区域 `before` + `after` | 只写回 `before` 区域；`move_selection` 同时恢复选区 |
| 结构命令（选区、图层、调色板、语义节点） | 结构快照 `{layers, activeLayerId, palette, selection, nodes}`，**像素缓冲共享引用** | 只恢复结构，不回滚之后发生的像素 |

这是有意选择的投影语义：`undo` 是"撤销这条命令的效果"，不是"回到某个时间点"。结构性命令的撤销不会把后来的绘画一并抹掉，因为那些像素属于各自的命令。

- 撤销/重做产生**新版本**；目标记录只切换 `undone` 标记，不删除历史（只追加）。
- 撤销命令本身不追加历史条目，避免"撤销的撤销"语义混乱；`redo` 直接找被标记的记录。
- 步骤级撤销（`target.stepId`）在 M2 **显式返回 INVALID_ARGUMENT**，不静默降级——它需要计划与命令的关联表。

## 6. 持久化布局与恢复

```
<root>/<projectId>/manifest.json              {formatVersion, documentId, revision, seq, savedAt}
<root>/<projectId>/snapshots/<revision>.json  完整文档（像素 base64 RGBA 字节）
<root>/<projectId>/journal/<seq>.json         已提交命令的写入效果
```

- **写入原子性**：临时文件 → `fsync` → 同目录 `rename`；读方永远看不到半份文件。写入失败抛 `STORAGE_WRITE_FAILED`，临时文件会被清理。
- **像素编码**：RGBA 字节序列再 base64，**不**用 `Uint32Array` 原始字节（会随平台字节序变化）。
- **快照保留**：默认最近 5 份，写入成功后清理更旧的。
- **日志内容**：只存"写完之后"的效果——像素命令存区域数据，结构命令存整篇文档。恢复时按 seq 顺序覆盖，不需要重放算法，也就不存在"算法版本变了旧日志重放不一致"的风险。
- **恢复校验**：快照存在 → 日志 revision 严格 +1 → seq 严格递增 → 引用图层存在 → 区域不越界。任一不满足即 `RECOVERY_REQUIRED`，**不猜测修复**。

恢复后的哈希一致性由测试保证（`packages/persistence/test/persistence.test.ts`：重放三条命令、含结构命令、含撤销各一例，与内存文档的合成哈希逐位相同）。

已知缺口（诚实清单）：

- 日志无压缩/compaction：长期使用后 `journal/` 会持续增长，需要定期 `save` 后清理已覆盖的旧条目（M3）。
- 日志缺一条即 `RECOVERY_REQUIRED`，没有"从更早快照重放"的降级路径。
- 恢复不自动校验合成哈希（由调用方或测试比对），避免每次启动都做一次全画布合成。

## 7. 本轮的接口调整（相对既有契约）

| 调整 | 位置 | 原因 |
| --- | --- | --- |
| `CommandService.submit(command, envelope, actor)` 增加命令名 | `command.ts` / `service.ts` | 命令名是路由元数据，不能塞进 payload（`draw` 的 `tool` 字段会与命令名冲突） |
| `LeaseManager.checkWrite` 去掉 generation 参数 | `lease.ts` | 保持 wire 契约不变，generation 在 L3 内部按 actor 记录 |
| `JournalEntry` 增加 `tool` 与 `change` | `ports.ts` | 恢复需要可重放的效果，审计需要命令名 |
| 新增 `@pas/persistence`（A1） | `packages/persistence` | 文件 I/O 与恢复算法不放进 L3 |

## 8. 覆盖到的验收场景

| 场景 | 证据 |
| --- | --- |
| AC-01 的 revision 部分 | 每次成功写入返回新版本；无操作不产生版本 |
| AC-09 幂等、冲突与超时 | `command-service.test.ts`：重放、MISMATCH、REVISION_CONFLICT、并发串行化 |
| AC-10 撤销 | 哈希级还原与重做；结构性撤销不误伤像素；步骤撤销显式拒绝 |
| AC-11 崩溃恢复 | 像素、结构、撤销三类日志重放哈希一致；日志空洞/损坏/引用不存在图层 → `RECOVERY_REQUIRED` |
| AC-12 保存失败 | 日志写入失败返回 `committed:true + STORAGE_WRITE_FAILED`；保存失败可重试，不假装已保存 |
| AC-13 的编辑权部分 | 单写入者、旧 generation 拒绝、空闲释放不直接交棒 |
