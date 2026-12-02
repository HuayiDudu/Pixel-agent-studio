/**
 * 测试入口：收集 packages/* / apps/* 下各包的 test 目录里的 .test.ts，交给 node:test 运行。
 *
 * 不用 vitest 的原因：本机沙箱禁止子进程通过管道捕获输出，vite 的 esbuild 服务
 * spawn 即 EPERM；node:test 不需要任何子进程，测试在隔离环境里也能跑。
 */
import { spawnSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'

function collect(dir, out) {
  let entries = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collect(full, out)
    else if (entry.name.endsWith('.test.ts')) out.push(full)
  }
  return out
}

const roots = ['packages', 'apps'].flatMap((group) =>
  readdirSync(group, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(group, entry.name, 'test'))
    .filter((dir) => {
      try {
        return statSync(dir).isDirectory()
      } catch {
        return false
      }
    }),
)

const files = roots.flatMap((dir) => collect(dir, []))
if (files.length === 0) {
  console.error('没有找到测试文件')
  process.exit(1)
}

const update = process.argv.includes('--update')
const result = spawnSync(
  process.execPath,
  ['--import', './tools/ts-resolve.mjs', '--test', '--test-isolation=none', ...files],
  { stdio: 'inherit', env: { ...process.env, ...(update ? { PAS_UPDATE_SNAPSHOTS: '1' } : {}) } },
)
process.exit(result.status ?? 1)
