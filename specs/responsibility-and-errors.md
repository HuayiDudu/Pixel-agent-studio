# 分层职责与错误归属（含编辑权空闲释放）

本文回答三个问题：**每一层管什么、谁能产生哪个错误码、编辑权在用户空闲时怎么释放。** 目的是让"同一个规则只在一个地方定义"，从而避免同一件事在两个层各判一次、给出两个码。

触发本文的直接原因：`create_document` 的 512 上限在协议 Schema 与领域层各判一次，Schema 先返回 `INVALID_ARGUMENT`，领域层却认为该返回 `LIMIT_EXCEEDED`。表面看是错误码不一致，根因是**错误码定义在 domain，却没有任何地方规定"由谁产生"**。

---

## 1. 五层 + 三个适配器

| 层 | 拥有的状态 | 可以依赖 | 只允许产生的错误 | 明确禁止 |
| --- | --- | --- | --- | --- |
| **L1 MCP 传输** | 连接、会话凭据、请求上下文 | L2 | `INVALID_ARGUMENT`（JSON 结构/协议级）、`INTERNAL_ERROR`（未捕获） | 业务判断、改文档、重写下层错误码 |
| **L2 协议（契约）** | 无状态（纯 Schema/DTO 描述） | domain 的公开类型 | `INVALID_ARGUMENT`（结构不合规）、`LIMIT_EXCEEDED`（**单次请求体积**的防御上限） | 容量业务判断、幂等/版本/编辑权判断、像素逻辑 |
| **L3 应用（用例）** | 文档会话、命令队列、幂等表、revision、`EditLease`、计划与任务、历史指针 | L4、L2 的常量 | `DOCUMENT_NOT_FOUND`、`REVISION_CONFLICT`、`LEASE_HELD`、`LEASE_LOST`、`IDEMPOTENT_MISMATCH`、`EVENT_GAP`、`LIMIT_EXCEEDED`（**业务容量**）、`COMMAND_CANCELLED`、`RECOVERY_REQUIRED` | 直接改像素（必须调内核）、直接读写磁盘（必须走适配器） |
| **L4 像素内核** | 像素缓冲与算法，无版本无历史 | L5 | `INVALID_ARGUMENT`（算法参数：空点、非整数、笔尖越界、选区为空） | 知道 `documentId`/`operationId`/`lease`；抛出非 `DomainError` 的异常 |
| **L5 领域** | 纯值对象与不变量（文档、图层、选区、调色板、语义节点、错误码词表） | 无 | `INVALID_ARGUMENT`、`LIMIT_EXCEEDED` | I/O、时间、随机数、事件、命令信封 |
| **A1 持久化适配器** | 文件（快照/日志/导出） | L5 序列化 | `STORAGE_WRITE_FAILED`、`RECOVERY_REQUIRED` | 决定业务命令是否合法 |
| **A2 投影适配器** | PNG 编码、缓存、树投影 | L5、L4 只读 | `SNAPSHOT_UNAVAILABLE`、`VISUAL_UNSUPPORTED` | 回滚已提交的像素、声明"模型已看到图" |
| **A3 宿主适配器** | Harness 能力探测 | L2 | `VISUAL_UNSUPPORTED`（转发） | 修改内核状态、泄漏器私有能力到通用协议 |

**依赖只能向下**：L1→L2→L3→L4→L5；A1/A2 只被 L3 调用；A3 只在 L1 边界。`tools/check-deps.mjs` 强制。

---

## 2. 错误归属矩阵（14 个码，唯一负责层）

"唯一负责层"意味着：**其他任何层都不得产生或改写这个码，只能原样转发。**

| 错误码 | 唯一产生层 | 触发条件 | 其他层的行为 | 客户端动作 |
| --- | --- | --- | --- | --- |
| `INVALID_ARGUMENT` | L1 / L2 / L4 / L5 各自在**自己职责内**产生 | 结构错、算法参数错、领域规则错 | 原样转发 | 改参数 |
| `LIMIT_EXCEEDED` | L2（请求体积）/ L3（业务容量） | 点数超上限 / 画布超 512、图层超 16 | 原样转发 | 缩小请求 |
| `DOCUMENT_NOT_FOUND` | L3 | 文档未打开 | 原样转发 | 创建或打开 |
| `REVISION_CONFLICT` | L3 | `baseRevision ≠ 当前` | 原样转发 | 重新观察 |
| `LEASE_HELD` | L3 | 对端持有编辑权 | 原样转发 | 请求交接/等待 |
| `LEASE_LOST` | L3 | generation 过期 | 原样转发 | 停止并重新获取 |
| `IDEMPOTENT_MISMATCH` | L3 | 同 ID 不同参数 | 原样转发 | 换 operationId |
| `EVENT_GAP` | L3 | 游标已压缩 | 原样转发 | 全量观察 |
| `COMMAND_CANCELLED` | L3 | 中止且未提交 | 原样转发 | 视任务而定 |
| `SNAPSHOT_UNAVAILABLE` | A2 | 编码/投影失败 | 由 L3 包装后转发 | 稍后重试观察 |
| `VISUAL_UNSUPPORTED` | A3 | 宿主不能收图 | 由 L3 包装后转发 | 结构化降级 |
| `STORAGE_WRITE_FAILED` | A1 | 磁盘失败 | 由 L3 包装后转发 | 保留内存状态 |
| `RECOVERY_REQUIRED` | A1 | 日志/快照需恢复 | 由 L3 包装后转发 | 先恢复 |
| `INTERNAL_ERROR` | L1（兜底） | 未分类异常 | 只能由最外层生成 | 看 `committed` |

### 四条硬规则

- **R1 唯一来源**：一个码只有一个产生层，其余层只转发。转发时**不得**改 code、不得吞掉、不得换成更"友好"的码。
- **R2 协议层只判结构**：类型、枚举、必填、整数性、字符串长度。**数值容量（512、16、256、4096、3、200、30000、32、16）一律不写在 Schema 的 `max()` 里**，交给 L3（业务容量）或 L2 的体积守卫。
- **R3 领域只判规则，不判状态**：文档存不存在、版本对不对、谁持有编辑权，都是 L3 的事。领域拿到的是"已经合法的对象"，它只检查对象自身的一致性。
- **R4 内核抛错必须可回滚**：抛错前要么没写入，要么已用逆补丁回滚；异常类型统一 `DomainError`，不允许裸 `Error` 穿透到应用层。

### 已落实的代码改动

| 改动 | 位置 | 效果 |
| --- | --- | --- |
| 移除 Schema 里的容量 `max()`（尺寸、调色板、点数、尺度、深度、页长、等待、步骤、笔尖） | `packages/protocol/src/tools.ts` | 512/16/256 这类判断只剩领域层一个入口 |
| 所有工具顶层 input 改 `.strict()` | 同上（`TOOLS = RAW_TOOLS.map(asStrict)`） | 多余参数直接 `INVALID_ARGUMENT`，不再"接受但静默丢弃" |
| 新增回归测试：Schema 放行 513、领域层返回 `LIMIT_EXCEEDED` | `packages/protocol/test/tools.test.ts` | 防止协议层再次偷偷加容量判断 |
| `selectionMode` 从契约移除 | 同上 | 契约只承诺已实现语义 |

---

## 3. 越界点与修复状态（P0 已完成 1/2/4）

| # | 问题 | 状态 | 处理 |
| --- | --- | --- | --- |
| 1 | `CommandEnvelope` / `CommandResult` 定义在 `domain` | ✅ **已解决** | 已迁到 `packages/application/src/command.ts`；domain 的测试断言这两个名字不再从 domain 导出 |
| 2 | `LIMITS` 在 protocol，容量值却来自 domain | ✅ **已解决** | `packages/domain/src/limits.ts` 是唯一事实源；protocol 的 `LIMITS` 只是命名视图；9 条一致性断言在 protocol 测试里 |
| 3 | `observation`/`event` DTO 定义在 protocol | 规则已定 | 允许保留在 protocol（它描述 wire 形状），但应用层**不得** import protocol——已写入白名单强制 |
| 4 | `EditLease` 未建模 | ✅ **已解决** | `packages/application/src/lease.ts` 定义 `EditLease` / `LeaseManager` / `LEASE_POLICY`，D1/D2/D3 已固化为常量并有测试 |
| 5 | `export_png` 归 `read` 但会写文件 | 待 M2 | 计划增加 `sideEffect: true` 标记；当前文档已注明"无版本副作用 ≠ 无副作用" |
| 6 | 内核就地改 `layer.pixels` | 规则已定 | 只有内核可写，其余层只读；内核以 `RegionPatch` 交接，不返回文档对象 |
| 7 | 错误码词表在 domain，只产生其中 2 个 | ✅ 本文明晰 | 词表是共享词，归属表见 §2 |

**P0 实际改动**：新增 `packages/application`（command / lease / plan / ports），移除 domain 的 `command.ts` 与 `plan.ts`，`limits.ts` 统一常量，`check-deps.mjs` 改为白名单模式，工具 Schema 的字面量改为常量引用。

---

## 4. 编辑权模块：用户空闲 60 秒自动释放

### 4.1 与现有设计是否一致

**部分一致**，结论如下：

- 一致的地方：架构 §5.2 的 `EditLease` 明确包含"过期信息"；PRD-F-030 要求任一时刻至多一个写入者；开发文档 §8 要求"交接不抢占当前原子命令"。你的提议建立在这三点之上，不冲突。
- **不一致的地方**：现有文档**没有**任何一条规定"用户空闲多久释放""释放给谁""谁发起倒计时"。所以这不是"已有设计的一部分"，而是一条**新增决策**（建议记为 DEC-13），必须补进需求决策文档，否则实现时又会各写各的。

### 4.2 状态机（把空闲释放加进去）

```text
                 user.input / agent.acquire
        ┌───────────────────────────────────────┐
        ▼                                       │
     IDLE ──────────────────────────────────────┤
        ▲                                       │
        │ user.release / idle-timeout           ▼
        │                                    WRITING(user)
        │                                       │
        │                       agent.request（被 LEASE_HELD 挡住）
        │                                       ▼
        │                                  HANDOFF(pending)
        │                                       │ 当前原子命令提交完成
        │                                       ▼
        └────────────────────────────────── WRITING(agent)
                                                │
                           agent.release / idle-timeout
```

任何状态下 `core.close` / `document.close` → `CLOSED`。

### 4.3 三条语义（已定，2026-12-02）

**D1｜自动释放给谁：`IDLE`，不直接给 Agent（已确认）。**
用户空闲超时后，租约回到"无人持有"，Agent 必须重新 `acquire_edit_control` 才能写。理由：自动交棒等于 Agent 在用户不知情时继续改画布，违反"用户可观察"。代码固化在 `LEASE_POLICY.releaseTarget = 'idle'`。

**D2｜倒计时何时开始：按需倒计时（方案 B，已确认）。**
只有 Agent 的 acquire 被 `LEASE_HELD` 挡住时才启动倒计时，期间用户任何写操作都会重置。纯定时（方案 A）的问题：用户思考 60 秒后 Agent 就接管了，而用户从没发出"让它接着画"的请求。代码固化在 `LEASE_POLICY.idleReleaseMode = 'on-demand'`，超时 60s、提示窗口 10s。

**D3｜什么算"有操作"：以写命令为准。**
用户提交任意写命令（含 `set_selection`）→ 重置计时；纯视图操作（平移、缩放、切图层预览）→ 不重置，因为"UI 视口不进入文档版本"（PRD 7.1）。计时器跑在 core，不跑在浏览器（关闭 UI 不影响核心，PRD-N-005）。

三条语义对应 `packages/application/src/lease.ts` 的 `LEASE_POLICY`，并有单元测试锁定（`packages/application/test/contracts.test.ts`）。

### 4.4 契约影响

| 项目 | 变化 |
| --- | --- |
| `acquire_edit_control` | 被挡住时返回 `LEASE_HELD`，`details.retryAfterMs` 给出建议等待时间；`waitMs` 上限由 L3 校验（不在 Schema） |
| `lease.changed` 事件 | 新增 `reason: "user-release" \| "idle-timeout" \| "agent-release" \| "cancel"` 与 `lastActivityAt` |
| 配置 | `userIdleMs`（默认 60000）、`idleReleaseMode: "on-demand" \| "always"`（默认 `on-demand`） |
| 错误码 | 不新增 |

### 4.5 需要补的文档

1. 需求决策文档新增 DEC-13：用户空闲自动释放（释放到 IDLE、默认 60s、按需倒计时）；
2. PRD §7.1 编辑权状态补一行"用户空闲超时"；
3. 架构 §6 状态机图补 `WRITING(user) --idle-timeout--> IDLE`。

---

## 5. 参数面审计（不只是颜色和透明度）

透明度其实分布在**三个不同位置**，不要混为一谈：

| 位置 | 现状 | 说明 |
| --- | --- | --- |
| 像素 alpha（颜色自带） | ✅ `color` 支持 RGBA / `#rrggbbaa` | 写入的像素值就带 alpha |
| 图层不透明度 | ✅ `manage_layers` 的 `opacity` 0—255 | 合成时乘以 alpha，不改像素 |
| 写入混合语义 | ⚠ **当前是覆盖，不是 alpha 混合** | 用半透明色画，结果是写入半透明像素，不会与下层颜色混合。这一点必须写进契约，否则使用者会误判 |

其余参数缺口（按"该不该加"分类）：

| 工具 | 缺什么 | 建议 | 优先级 |
| --- | --- | --- | --- |
| `create_document` | 初始图层名 | ✅ 已加 `layerName?` | 已做 |
| `manage_palette` | 条目别名 | ✅ 已加 `name?` | 已做 |
| `import_png` | 目标尺寸不匹配时怎么办 | 加 `fit: "error" \| "scale-nearest" \| "crop"`，默认 `error`（不猜意图） | P0 |
| `export_png` | 透明底拍平、整数倍导出 | 加 `background?: color`、`scale?: 1\|2\|4\|8` | P0 |
| `draw` | 独立"不透明度" | **不加**：alpha 已在 `color` 里，再加一层会让人以为写入是混合 | 不加 |
| `draw` | `blend` 混合模式 | 不加（P1 方向：加也不该在首版） | P1 |
| `set_selection` | 并集/差集 | **已决定不做**，只保留 replace | 不做 |
| `manage_layers` | duplicate / merge | P2 | 延后 |
| `get_observation` | 原始 RGBA 数据块 | 不加（PNG 已够，避免体积爆炸） | 不加 |

---

## 6. 改造顺序（先契约、再状态、后传输）

| 阶段 | 内容 | 为什么先做 |
| --- | --- | --- |
| P0（M2 前） | ① `CommandEnvelope/CommandResult` 迁到 application；② `LIMITS` 单一事实源 + 一致性断言；③ 应用层接口定义（`CommandService.submit`） | 这三件事决定 M2 的代码长什么样，晚改成本翻倍 |
| P1（M2） | `LeaseManager`（含 §4.3 的空闲释放）、幂等表、revision、历史、持久化 | 状态都在 L3，一次做齐 |
| P2（M3） | MCP 边界：Schema 校验 → `LIMIT` 守卫 → 调 L3 → 序列化 DTO | 边界最薄，等内部稳定再包 |

**低耦合的验收标准**（可自动化）：依赖图无环；每层只 import 下一层；14 个错误码的产生点与本文 §2 一致；同一规则（512/16/256）在全仓库只出现一次。
