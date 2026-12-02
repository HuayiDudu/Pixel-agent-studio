/**
 * 推荐入口：`pnpm start [-- --data-dir <dir>] [--port <port>]`
 *
 * 先用同一份配置把 `dsh-bundle/cordis.patch.yml` 同步到当前 token/端口，再启动核心。
 * 这样不会出现「核心用的 token 和 DSH 插件里的 token 不一致」的 401 陷阱。
 */
import { writeBundlePatch } from '../apps/core/src/bundle.ts'
import { parseConfig } from '../apps/core/src/config.ts'
import { runCore } from '../apps/core/src/main.ts'

const config = parseConfig()

// 补丁同步是便利功能：即使 dsh-bundle 目录被删掉，核心也应该能独立启动。
try {
  const patch = writeBundlePatch(config)
  if (patch.changed) {
    console.log(`已同步 DSH bundle 连接配置：${patch.file}`)
    console.log('  （如果 DSH 已经在运行，重启 DSH 才会使用新的 token/地址）')
  }
} catch (error) {
  console.warn(`未能同步 DSH bundle 配置：${error instanceof Error ? error.message : String(error)}`)
}

try {
  await runCore(config)
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(message)
  if (/EPERM|EACCES/.test(message)) {
    console.error('无法读写数据目录：如果从受限 shell 启动，请用 --data-dir 指向可写目录，例如：')
    console.error('  pnpm start -- --data-dir ./.pas-data')
  }
  process.exit(1)
}
