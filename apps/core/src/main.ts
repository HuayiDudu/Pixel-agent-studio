import { existsSync } from 'node:fs'
import { parseConfig, mcpUrl, type CoreConfig } from './config.ts'
import { DocumentManager } from './documents.ts'
import { createCoreServer } from './http.ts'

/**
 * 启动入口：`node apps/core/src/main.ts [--data-dir <dir>] [--port 38127] [--headless]`
 *
 * 文档只保存在进程内存里：关闭核心后未导出的内容会丢失。
 * 保留画面的方式是 `export_png(directory)`，写到调用方（通常是 Agent）的工作区。
 */

export interface RunningCore {
  readonly config: CoreConfig
  readonly manager: DocumentManager
  readonly close: () => Promise<void>
}

export async function startCore(config: CoreConfig): Promise<RunningCore> {
  const manager = new DocumentManager()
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
        await manager.close(documentId).catch(() => undefined)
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
  console.log(`  凭据文件: ${config.tokenFile}`)
  console.log('  文档:     仅内存，不落盘；用 export_png(directory) 导出 PNG')
  if (!existsSync(config.webRoot)) {
    console.log(`  ⚠ Web 静态目录不存在：${config.webRoot}（可用 --web-root 指定）`)
  }
  if (config.headless) console.log('  (headless：不提供 Web UI)')

  const shutdown = async (): Promise<void> => {
    console.log('正在关闭（内存中的文档会丢失）…')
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
