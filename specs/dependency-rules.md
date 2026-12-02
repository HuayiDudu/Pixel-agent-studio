# 依赖规则与强制手段

本文落实架构设计 §3 与开发文档 §3 的依赖方向。**P0 起改为白名单强制**：每个包必须在 `tools/check-deps.mjs` 的白名单里登记允许依赖的 workspace 包，未登记即失败。

## 允许的依赖方向

```
web ─────────────┐
mcp-server ──────┼──▶ application ──▶ kernel ──▶ domain
harness-adapter ─┘         │
                           └──▶ ports（Clock / IdSource / Persistence / Projection / EventSink）
persistence（A1）──▶ application（实现端口）──▶ domain
protocol ──▶ domain（只读类型；不被 application 反向依赖）
```

## 白名单（`tools/check-deps.mjs`）

| 包 | 允许依赖 | 明确禁止 |
| --- | --- | --- |
| `@pas/domain` | 无 | React / DOM / MCP SDK / zod / `node:*` |
| `@pas/kernel` | `@pas/domain` | React / DOM / MCP SDK / zod / `node:*` |
| `@pas/application` | `@pas/domain`、`@pas/kernel` | React / DOM / MCP SDK / `node:*` / **`@pas/protocol`** |
| `@pas/persistence`（A1） | `@pas/domain`、`@pas/application` | React / DOM / MCP SDK（**允许** `node:*`，它就是文件适配器） |
| `@pas/protocol` | `@pas/domain` | React / DOM / MCP SDK / `node:*` / **`@pas/application`** / `@pas/kernel` |

`application` 与 `protocol` **互相不可依赖**：

- 应用层不知道 wire format，它返回内部 `CommandResult`；
- 协议层描述 wire 形状，不 import 应用层实现；
- 两者的结构一致性由测试保证（`packages/protocol/test/tools.test.ts` 里用应用层构造函数产出结果，再用 wire schema 校验）。

## 强制检查项

1. 包名必须在白名单表里登记（新增包不登记即失败）；
2. `package.json` 声明的 `@pas/*` 依赖 ⊆ 白名单；
3. `src` 里 import 的 `@pas/*` ⊆ 白名单，且必须在 `package.json` 声明过；
4. 核心包 `src` 不得引用 React、DOM、MCP SDK、`node:*`；
5. 任何包不得 import `apps/*`。

`test/` 不参与第 2—4 项：测试允许 import `node:test`、自身包名，以及跨层断言（例如 protocol 的测试 import application 的构造函数）。

## 三条工程约定

### 1. 相对 import 带 `.ts` 后缀

示例：`import { bounds } from './bounds.ts'`。

原因：本机用 Node 类型擦除直接跑 TypeScript，它不会把 `./bounds.js` 重写为 `./bounds.ts`。`tsconfig.json` 因此开启 `allowImportingTsExtensions`（需配合 `noEmit`）。

### 2. 包名 import 由 `tools/ts-resolve.mjs` 解析

`@pas/domain` 等包名在运行时映射到 `packages/*/src/index.ts`。原因：Node 的类型擦除拒绝 `node_modules` 下的 `.ts`（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），而本机沙箱里 esbuild/vite 无法启动。

### 3. 容量数字只有一个来源

- `packages/domain/src/limits.ts` 是**唯一**定义处（`MAX_DOCUMENT_DIMENSION`、`MAX_LAYERS`、`MAX_PALETTE_ENTRIES`、`MAX_BRUSH_SIZE`、`MAX_PLAN_STEPS`、`MAX_*_LENGTH`、观察限制等）；
- `packages/protocol/src/version.ts` 的 `LIMITS` 只是**对外命名的视图**，值全部来自领域常量；
- `packages/protocol/src/schemas.ts` 的字符串长度用 `MAX_ID_LENGTH` / `MAX_NAME_LENGTH` / `MAX_TEXT_LENGTH`；
- 协议层**不写**任何数值容量（见 `specs/responsibility-and-errors.md` R2）。

一致性由测试守护：`LIMITS.maxDocumentSize === MAX_DOCUMENT_DIMENSION` 等 9 条断言。
