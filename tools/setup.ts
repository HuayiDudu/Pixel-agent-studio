/**
 * 生成本地 DSH bundle 连接配置。
 *
 * 仓库里的 `plugins/pas-mcp/cordis.patch.yml` 是一份无凭据的占位配置，保证干净仓库
 * 可以直接安装 bundle；本脚本把当前数据目录里的 token、端口与 MCP 地址写进去。
 * 生成物只影响工作区，不改变已提交的占位版本。
 *
 * 用法：
 *   pnpm setup                     # 使用平台默认数据目录
 *   pnpm setup -- --data-dir ./data
 *   pnpm setup -- --port 38127
 *   pnpm setup -- --quiet          # 只在内容变化时输出（供 prepare 调用）
 */
import { mcpUrl, parseConfig } from '../apps/core/src/config.ts'
import { BUNDLE_DIR, writeBundlePatch } from '../apps/core/src/bundle.ts'
import { TOOLS } from '@pas/protocol'

const quiet = process.argv.includes('--quiet')
const isCi = ['1', 'true'].includes((process.env.CI ?? '').toLowerCase())

function main(): void {
  // CI 只做类型检查与测试，不需要本机凭据，也不应该把 token 写进工作区。
  if (isCi && !process.argv.includes('--force')) {
    if (!quiet) console.log('CI 环境：跳过 DSH bundle 凭据生成（可用 --force 覆盖）')
    return
  }

  const config = parseConfig()
  const result = writeBundlePatch(config)
  if (quiet && !result.changed) return

  console.log(result.changed ? `已更新 ${result.file}` : `无需更新 ${result.file}（内容已是最新）`)
  console.log(`  MCP 地址:   ${mcpUrl(config)}`)
  console.log(`  凭据目录:   ${config.dataDir}`)
  console.log(`  token 文件: ${config.tokenFile}`)
  console.log('  文档:       仅内存，不落盘（用 export_png(directory) 导出）')
  console.log('')
  console.log('下一步：')
  console.log('  1. 启动核心：pnpm start')
  console.log(`  2. 在 DSH 的 Plugins 里安装/启用本地目录：${BUNDLE_DIR}`)
  console.log('     （已安装过的话，改动补丁后重启 DSH 才会重新读取）')
  console.log(`  3. 新会话里确认出现 ${TOOLS.length} 个 mcp__pixel__* 工具`)
}

const isDirectRun = process.argv[1] !== undefined && /setup\.ts$/.test(process.argv[1])
if (isDirectRun) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    // prepare 阶段不应因为本机凭据/目录问题让 pnpm install 失败；pnpm start 会再报一次。
    process.exit(quiet ? 0 : 1)
  }
}
