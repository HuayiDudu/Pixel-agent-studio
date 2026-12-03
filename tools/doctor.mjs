#!/usr/bin/env node
/**
 * 交付完整性自检（只读）。
 *
 * 运行：pnpm doctor
 *
 * 检查三类内容：
 * 1. bundle 清单与资产是否齐全，patch 是否指向真实存在的文件；
 * 2. MCP 工具契约快照是否仍为 21 个工具；
 * 3. 待提交内容里是否混入了本机 token，以及是否残留开发目录。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const errors = []
const warnings = []
let passed = 0

function ok(label) {
  passed += 1
  console.log(`  ok    ${label}`)
}

function fail(label, detail) {
  errors.push(`${label}${detail === undefined ? '' : `：${detail}`}`)
  console.log(`  FAIL  ${label}${detail === undefined ? '' : `（${detail}）`}`)
}

function warn(label, detail) {
  warnings.push(`${label}${detail === undefined ? '' : `：${detail}`}`)
  console.log(`  warn  ${label}${detail === undefined ? '' : `（${detail}）`}`)
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

console.log('Pixel Agent Studio · 交付自检\n')

// 1. Node 版本
const [major, minor] = process.versions.node.split('.').map(Number)
if (major > 22 || (major === 22 && minor >= 18)) ok(`Node ${process.versions.node}`)
else fail('Node 版本过低', `需要 >= 22.18，当前 ${process.versions.node}`)

// 2. bundle 清单
const bundleDir = path.join(root, 'plugins/pas-mcp')
const manifestFile = path.join(bundleDir, 'package.json')
if (!existsSync(manifestFile)) {
  fail('缺少 plugins/pas-mcp/package.json')
} else {
  const manifest = readJson(manifestFile)
  const declared = manifest?.dsh?.bundle?.patch
  if (typeof declared !== 'string') {
    fail('plugins/pas-mcp/package.json 缺少 dsh.bundle.patch')
  } else {
    const patchFile = path.resolve(bundleDir, declared)
    if (existsSync(patchFile)) ok(`bundle patch 存在：${path.relative(root, patchFile)}`)
    else fail('bundle patch 指向的文件不存在', declared)
  }
  for (const field of ['name', 'version', 'description']) {
    if (typeof manifest[field] === 'string' && manifest[field].length > 0) ok(`plugins/pas-mcp/package.json 有 ${field}`)
    else fail(`plugins/pas-mcp/package.json 缺少 ${field}`)
  }
}

// 3. bundle 资产
for (const relative of ['locale/zh.json', 'locale/en.json', 'icon.svg', 'README.md', 'skill/index.js', 'skills/pixel-art/SKILL.md']) {
  const file = path.join(bundleDir, relative)
  if (!existsSync(file) || statSync(file).size === 0) fail(`缺少 bundle 资产：plugins/pas-mcp/${relative}`)
  else ok(`bundle 资产：plugins/pas-mcp/${relative}`)
}
const skillFile = path.join(bundleDir, 'skills/pixel-art/SKILL.md')
if (existsSync(skillFile)) {
  const skill = readFileSync(skillFile, 'utf8')
  const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skill)?.[1] ?? ''
  const name = /^name:\s*(\S+)/m.exec(header)?.[1]
  const hasDescription = /^description:\s*\S/m.test(header)
  if (name === 'pixel-art' && hasDescription) ok('技能 frontmatter：pixel-art + 描述')
  else fail('技能 frontmatter 不完整', '需要 name: pixel-art 与 description')
}
for (const locale of ['zh', 'en']) {
  try {
    const meta = readJson(path.join(bundleDir, 'locale', `${locale}.json`))?.meta
    if (typeof meta?.title === 'string' && typeof meta?.description === 'string') ok(`locale/${locale}.json 元数据完整`)
    else fail(`locale/${locale}.json 缺少 meta.title / meta.description`)
  } catch (error) {
    fail(`locale/${locale}.json 解析失败`, error.message)
  }
}

// 4. patch 内容
const patchFile = path.join(bundleDir, 'cordis.patch.yml')
if (existsSync(patchFile)) {
  const patch = readFileSync(patchFile, 'utf8')
  const checks = [
    [/serverName:\s*pixel\b/, 'serverName: pixel'],
    [/transport:\s*streamable-http\b/, 'transport: streamable-http'],
    [/url:\s*http:\/\/127\.0\.0\.1:\d+\/mcp/, '回环 MCP 地址'],
    [/Authorization:\s*'Bearer\s+\S+'/, 'Authorization 头'],
    [/failOnStartupError:\s*false/, 'failOnStartupError: false'],
    [/id:\s*pas-skill[\s\S]*?name:\s*'@local\/pas-mcp\/skill'/, '技能提供方条目'],
  ]
  for (const [pattern, label] of checks) {
    if (pattern.test(patch)) ok(`patch ${label}`)
    else fail(`patch 缺少 ${label}`)
  }
  if (patch.includes('__PAS_TOKEN__')) {
    warn('patch 仍是占位 token', '运行 pnpm setup（或 pnpm start）写入本机 token 后再接入 DSH')
  }
}

// 5. 工具契约快照
const snapshotFile = path.join(root, 'packages/protocol/test/__snapshots__/tools.v1.json')
if (!existsSync(snapshotFile)) {
  fail('缺少工具契约快照')
} else {
  const snapshot = readJson(snapshotFile)
  const tools = Array.isArray(snapshot?.tools) ? snapshot.tools : []
  if (tools.length === 21) ok('工具契约：21 个工具')
  else fail('工具数量与交付说明不一致', `快照 ${tools.length} 个，README 声明 21 个`)
  const missing = tools.filter((tool) => typeof tool?.name !== 'string' || typeof tool?.kind !== 'string')
  if (missing.length === 0) ok('每个工具都有 name 与 kind')
  else fail('工具快照字段不完整', `${missing.length} 个`)
}

// 6. 运行时入口
for (const relative of [
  'tools/start.ts',
  'tools/setup.ts',
  'tools/ts-resolve.mjs',
  'apps/core/src/main.ts',
  'apps/core/src/http.ts',
  'apps/web/public/index.html',
]) {
  if (existsSync(path.join(root, relative))) ok(`运行时文件：${relative}`)
  else fail(`缺少运行时文件：${relative}`)
}
for (const pkg of ['domain', 'kernel', 'application', 'projection', 'protocol', 'mcp-server']) {
  const entry = path.join(root, 'packages', pkg, 'src', 'index.ts')
  if (existsSync(entry)) ok(`包入口：packages/${pkg}/src/index.ts`)
  else fail(`缺少包入口：packages/${pkg}/src/index.ts`)
}

// 7. 待提交内容中的本机 token（只查 index，工作区的本地 token 是正常的）
const gitCandidates = [process.env.GIT_BIN, 'git']
if (process.platform === 'win32') {
  gitCandidates.push('C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Program Files (x86)\\Git\\cmd\\git.exe')
}
let scan
for (const bin of gitCandidates) {
  if (bin === undefined) continue
  scan = spawnSync(bin, ['grep', '--cached', '-I', '-n', '-E', 'pas-[0-9a-f]{36}'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  })
  if (scan.error === undefined) break
}
if (scan === undefined || scan.error !== undefined) {
  warn('跳过 token 扫描', '当前环境没有可用的 git')
} else if (scan.status === 0 && scan.stdout.trim().length > 0) {
  fail('待提交内容里出现本机 token', scan.stdout.trim().split('\n')[0])
} else if (scan.status === 1) {
  ok('待提交内容无本机 token')
} else {
  warn('token 扫描未完成', scan.stderr.trim().split('\n')[0] ?? `exit ${scan.status}`)
}

// 8. 开发残留
for (const relative of ['.work', 'projects', 'exports', '.pas-token', '.node-modules-staged']) {
  if (existsSync(path.join(root, relative))) warn(`存在开发/运行时残留：${relative}`, '不应随交付上传')
}

console.log('')
console.log(`结果：${passed} 项通过，${warnings.length} 项警告，${errors.length} 项失败`)
if (warnings.length > 0) for (const item of warnings) console.log(`  warn  ${item}`)
if (errors.length > 0) {
  for (const item of errors) console.error(`  FAIL  ${item}`)
  process.exit(1)
}
console.log('交付自检通过')
