/**
 * 依赖方向检查（P0 版）。
 *
 * 规则来自架构设计 §3 与 specs/dependency-rules.md：
 *   web ─┐
 *   mcp ─┼──▶ application ──▶ kernel ──▶ domain
 *        └──▶ protocol（只做 wire 描述，不被 application 反向依赖）
 *
 * 与上一版的区别：不再只查"有没有环"，而是用一张**白名单**表声明每个包
 * 允许依赖哪些 workspace 包。新增包必须登记，未登记即失败。
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const problems = []
const notes = []

/** 每个 workspace 包允许依赖的 @pas/* 包（白名单，空数组表示不得依赖任何工作区包）。 */
const ALLOWED_WORKSPACE_DEPS = {
  '@pas/domain': [],
  '@pas/kernel': ['@pas/domain'],
  '@pas/protocol': ['@pas/domain'],
  '@pas/application': ['@pas/domain', '@pas/kernel'],
  '@pas/persistence': ['@pas/domain', '@pas/application'],
  '@pas/projection': ['@pas/domain', '@pas/kernel'],
  '@pas/mcp-server': ['@pas/application', '@pas/domain', '@pas/projection', '@pas/protocol'],
  '@pas/core': ['@pas/application', '@pas/domain', '@pas/kernel', '@pas/mcp-server', '@pas/persistence', '@pas/projection', '@pas/protocol'],
  '@pas/web': [],
}

/** 核心包不得引用这些外部实现；'node:' 表示任何 Node 内置模块。 */
const FORBIDDEN_EXTERNAL = {
  '@pas/domain': ['react', 'react-dom', '@modelcontextprotocol/sdk', 'zod', 'node:'],
  '@pas/kernel': ['react', 'react-dom', '@modelcontextprotocol/sdk', 'zod', 'node:'],
  '@pas/application': ['react', 'react-dom', '@modelcontextprotocol/sdk', 'node:'],
  '@pas/protocol': ['react', 'react-dom', '@modelcontextprotocol/sdk', 'node:'],
  // A1 适配器允许 node:*，但仍不得引用 UI 或 MCP 实现。
  '@pas/persistence': ['react', 'react-dom', '@modelcontextprotocol/sdk'],
  // A2 投影同样允许 node:*（zlib 编码 PNG）。
  '@pas/projection': ['react', 'react-dom', '@modelcontextprotocol/sdk'],
  // L1 边界：允许 MCP SDK 与 zod，但不得引用持久化/UI。
  '@pas/mcp-server': ['react', 'react-dom', '@pas/persistence', '@pas/kernel'],
  // 组合根：允许全部库与 node:*，只禁止 UI 框架（UI 在 apps/web）。
  '@pas/core': ['react', 'react-dom'],
  // 静态 Web 资源：没有 src，仍登记以保持白名单完整。
  '@pas/web': [],
}

const PACKAGE_DIRS = ['packages', 'apps']

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function collectWorkspacePackages() {
  const found = []
  for (const group of PACKAGE_DIRS) {
    const groupDir = path.join(root, group)
    if (!existsSync(groupDir)) continue
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dir = path.join(groupDir, entry.name)
      const manifestPath = path.join(dir, 'package.json')
      if (!existsSync(manifestPath)) continue
      found.push({ dir, group, folder: entry.name, manifest: readJson(manifestPath) })
    }
  }
  return found
}

function collectImports(dir) {
  const specifiers = new Set()
  const walk = (current) => {
    if (!existsSync(current)) return
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!/\.(ts|tsx|js|mjs)$/.test(entry.name)) continue
      const source = readFileSync(full, 'utf8')
      const pattern = /(?:from|import)\s+['"]([^'"]+)['"]/g
      let match
      while ((match = pattern.exec(source)) !== null) specifiers.add(match[1])
    }
  }
  // 只检查生产代码：测试允许 import node:test、自身包名与跨层断言。
  walk(path.join(dir, 'src'))
  return specifiers
}

const packages = collectWorkspacePackages()
const names = new Set(packages.map((pkg) => pkg.manifest.name))

for (const pkg of packages) {
  const name = pkg.manifest.name
  const forbidden = FORBIDDEN_EXTERNAL[name]
  if (!forbidden) {
    problems.push(`${name} 未在 ALLOWED_WORKSPACE_DEPS 中登记，新增包必须显式声明允许依赖`)
    continue
  }
  const allowed = ALLOWED_WORKSPACE_DEPS[name]
  const imports = collectImports(pkg.dir)
  const declared = Object.keys(pkg.manifest.dependencies ?? {}).filter((dep) => dep.startsWith('@pas/'))

  for (const dep of declared) {
    if (!names.has(dep)) problems.push(`${name} 声明的 workspace 依赖不存在：${dep}`)
    if (!allowed.includes(dep)) problems.push(`${name} 不得依赖 ${dep}（白名单：${allowed.join(', ') || '无'}）`)
  }

  const used = [...imports].filter((spec) => spec.startsWith('@pas/') && spec !== name)
  for (const dep of used) {
    if (!declared.includes(dep)) problems.push(`${name} 在 src 中 import 了未声明的依赖 ${dep}`)
    if (!allowed.includes(dep)) problems.push(`${name} 在 src 中跨层引用 ${dep}`)
  }

  for (const spec of imports) {
    const hit = forbidden.find((entry) => (entry.endsWith(':') ? spec.startsWith(entry) : spec === entry))
    if (hit) problems.push(`${name} 不得引用 ${spec}（命中禁用项 ${hit}）`)
    if (spec.startsWith('apps/') || spec.includes('/apps/')) {
      problems.push(`${name} 引用了 apps 下的实现：${spec}`)
    }
  }

  for (const dep of declared) {
    if (!used.includes(dep)) notes.push(`${name} 声明了 src 未使用的依赖 ${dep}`)
  }
}

console.log(
  `检查 ${packages.length} 个 workspace 包：${packages.map((p) => `${p.manifest.name}(${p.folder})`).join(', ')}`,
)
for (const note of notes) console.log(`note: ${note}`)
if (problems.length === 0) {
  console.log('依赖方向检查通过（白名单）')
  process.exit(0)
}
for (const problem of problems) console.error(`error: ${problem}`)
process.exit(1)
