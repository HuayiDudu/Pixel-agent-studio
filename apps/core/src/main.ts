import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { parseConfig, mcpUrl, type CoreConfig } from './config.ts'
import { ProjectManager } from './project.ts'
import { createCoreServer } from './http.ts'

/**
 * 启动入口：`node apps/core/src/main.ts [--data-dir <dir>] [--port 38127] [--headless]`
 *
 * 数据默认写到平台数据目录（见 config.ts），不会污染代码仓库。
 * 关闭浏览器不影响核心；SIGINT 时先关闭文档（触发最终保存）再退出。
 */

export interface RunningCore {
  readonly config: CoreConfig
  readonly manager: ProjectManager
  readonly close: () => Promise<void>
}

export async function startCore(config: CoreConfig): Promise<RunningCore> {
  await mkdir(config.dataDir, { recursive: true })
  await mkdir(config.projectsDir, { recursive: true })
  await mkdir(config.exportsDir, { recursive: true })
  const manager = new ProjectManager(config)
  const server = createCoreServer(manager, config)
  const tick = setInterval(() => {
    try {
      manager.service.tick()
    } catch {
      // 租约推进失败不应该杀掉核心进程
    }
  }, config.idleTickMs)
  tick.unref()

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port, config.host, () => resolve())
  })

  return {
    config,
    manager,
    async close() {
      clearInterval(tick)
      await new Promise<void>((resolve) => server.close(() => resolve()))
      for (const documentId of [...manager.service.documents]) {
        await manager.service.close(documentId).catch(() => undefined)
      }
    },
  }
}

/** 启动并打印连接信息；`tools/start.ts` 复用它，先同步 bundle 补丁再启动。 */
export async function runCore(config: CoreConfig): Promise<RunningCore> {
  const core = await startCore(config)
  const base = `http://${config.host}:${config.port}`
  console.log('Pixel Agent Studio core 已启动')
  console.log(`  MCP:     ${mcpUrl(config)}`)
  console.log(`  Web:     ${base}/?token=${config.token}`)
  console.log(`  Token:   ${config.token}`)
  console.log(`  数据目录: ${config.dataDir}`)
  console.log(`  项目:     ${config.projectsDir}`)
  console.log(`  导出:     ${config.exportsDir}`)
  console.log(`  凭据文件: ${config.tokenFile}`)
  if (!existsSync(config.webRoot)) {
    console.log(`  ⚠ Web 静态目录不存在：${config.webRoot}（可用 --web-root 指定）`)
  }
  if (config.headless) console.log('  (headless：不提供 Web UI)')
  if (path.resolve(config.dataDir) === path.resolve(process.cwd())) {
    console.log('  ⚠ 数据目录就是当前目录：projects/ 与 exports/ 会落在这里，请确保已加入 .gitignore')
  }

  const shutdown = async (): Promise<void> => {
    console.log('正在关闭…')
    await core.close()
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
  return core
}

async function main(): Promise<void> {
  await runCore(parseConfig())
}

const isDirectRun = process.argv[1] !== undefined && /main\.ts$/.test(process.argv[1])
if (isDirectRun) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
