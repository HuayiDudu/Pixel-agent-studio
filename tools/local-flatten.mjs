/**
 * 本地工具：把 pnpm 的 .pnpm 虚拟存储摊平成 npm 风格的真实目录 node_modules。
 *
 * 为什么需要：本机沙箱里 Node 无法解析 pnpm 创建的 junction 链接
 * （fs.realpath 不跟随，依赖查找走不到 .pnpm 里的真实包目录），
 * vitest / esbuild 因此启动失败。正常开发机不需要这个脚本，直接 pnpm install 即可。
 *
 * 用法：node tools/local-flatten.mjs
 */
import { cp, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const modules = path.join(root, 'node_modules')
const staged = path.join(root, '.node-modules-staged')

async function listPackages(depRoot) {
  const out = []
  const entries = await readdir(depRoot, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('@')) {
      const scoped = await readdir(path.join(depRoot, entry.name), { withFileTypes: true })
      for (const child of scoped) {
        if (child.isDirectory()) out.push(`${entry.name}/${child.name}`)
      }
    } else {
      out.push(entry.name)
    }
  }
  return out
}

async function main() {
  if (!existsSync(modules)) {
    console.error('node_modules 不存在，先运行 pnpm install')
    process.exitCode = 1
    return
  }
  // 只处理一次：已存在暂存目录说明上次没有清理干净。
  await rm(staged, { recursive: true, force: true })
  await rename(modules, staged)

  const virtualStore = path.join(staged, '.pnpm')
  const depRoots = []
  const hiddenHoist = path.join(virtualStore, 'node_modules')
  if (existsSync(hiddenHoist)) depRoots.push(hiddenHoist)
  for (const entry of await readdir(virtualStore, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'node_modules') continue
    depRoots.push(path.join(virtualStore, entry.name, 'node_modules'))
  }

  const sources = new Map()
  for (const depRoot of depRoots) {
    if (!existsSync(depRoot)) continue
    for (const name of await listPackages(depRoot)) {
      if (name.startsWith('@pas/')) continue
      if (!sources.has(name)) sources.set(name, path.join(depRoot, name))
    }
  }

  await mkdir(modules, { recursive: true })
  let copied = 0
  for (const [name, source] of sources) {
    const target = path.join(modules, name)
    await mkdir(path.dirname(target), { recursive: true })
    await cp(source, target, { recursive: true, dereference: true })
    copied += 1
  }
  const info = await stat(modules)
  console.log(`摊平完成：${copied} 个包 -> ${modules}（${info.isDirectory() ? 'ok' : 'fail'}）`)
  console.log(`原始布局保留在 ${staged}，确认无误后可手动删除。`)
}

await main()
