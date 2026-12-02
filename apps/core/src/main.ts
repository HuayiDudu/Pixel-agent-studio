import { mkdir } from 'node:fs/promises'
import { parseConfig, mcpUrl, type CoreConfig } from './config.ts'
import { ProjectManager } from './project.ts'
import { createCoreServer } from './http.ts'

/**
 * 启动入口：`node apps/core/src/main.ts --workspace <dir> [--port 38127] [--headless]`
 *
 * 关闭浏览器不影响核心；SIGINT 时先关闭文档（触发最终保存）再退出。
 */

export interface RunningCore {
  readonly config: CoreConfig
  readonly manager: ProjectManager
  readonly close: () => Promise<void>
}

export async function startCore(config: CoreConfig): Promise<RunningCore> {
  await mkdir(config.workspace, { recursive: true })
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

async function main(): Promise<void> {
  const config = parseConfig()
  const core = await startCore(config)
  const base = `http://${config.host}:${config.port}`
  console.log(`Pixel Agent Studio core 已启动`)
  console.log(`  MCP:   ${mcpUrl(config)}`)
  console.log(`  Web:   ${base}/?token=${config.token}`)
  console.log(`  Token: ${config.token}`)
  console.log(`  Workspace: ${config.workspace}`)
  if (config.headless) console.log('  (headless：不提供 Web UI)')

  const shutdown = async (): Promise<void> => {
    console.log('正在关闭…')
    await core.close()
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
}

const isDirectRun = process.argv[1] !== undefined && /main\.ts$/.test(process.argv[1])
if (isDirectRun) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
