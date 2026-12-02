/**
 * 生成本地 DSH bundle 连接配置。
 *
 * 仓库不保存任何 token：`dsh-bundle/cordis.patch.yml.example` 是模板，
 * 本脚本把当前数据目录里的 token、端口与 MCP 地址写进 `cordis.patch.yml`。
 * 生成物已被 .gitignore 排除，重复运行是幂等的。
 *
 * 用法：
 *   pnpm setup                     # 使用平台默认数据目录
 *   pnpm setup -- --data-dir ./data
 *   pnpm setup -- --port 38127
 */
import { mcpUrl, parseConfig } from '../apps/core/src/config.ts'
import { BUNDLE_DIR, writeBundlePatch } from '../apps/core/src/bundle.ts'

function main(): void {
  const config = parseConfig()
  const result = writeBundlePatch(config)
  console.log(result.changed ? `已更新 ${result.file}` : `无需更新 ${result.file}（内容已是最新）`)
  console.log(`  MCP 地址:   ${mcpUrl(config)}`)
  console.log(`  数据目录:   ${config.dataDir}`)
  console.log(`  文档保存:   ${config.projectsDir}`)
  console.log(`  PNG 导出:   ${config.exportsDir}`)
  console.log(`  token 文件: ${config.tokenFile}`)
  console.log('')
  console.log('下一步：')
  console.log('  1. 启动核心：pnpm start')
  console.log(`  2. 在 DSH 的 Plugins 里安装/启用本地目录：${BUNDLE_DIR}`)
  console.log('     （已安装过的话，改动补丁后重启 DSH 才会重新读取）')
  console.log('  3. 新会话里确认出现 23 个 mcp__pixel__* 工具')
}

const isDirectRun = process.argv[1] !== undefined && /setup\.ts$/.test(process.argv[1])
if (isDirectRun) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
