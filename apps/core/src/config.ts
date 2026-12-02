import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DEFAULT_MCP_PORT } from '@pas/protocol'

/**
 * 启动配置。
 *
 * 默认只绑定回环地址。凭据优先级：`PAS_TOKEN` 环境变量 → `<workspace>/.pas-token`（不存在则生成）。
 * 持久化到文件是为了让"配置型 DSH bundle 里写死的 Bearer"与重启后的核心仍然一致。
 */

export interface CoreConfig {
  /** 项目根目录：每个项目一个子目录（manifest/snapshots/journal/exports）。 */
  readonly workspace: string
  readonly host: string
  readonly port: number
  readonly token: string
  /** 只开 API 与 MCP，不提供 Web UI。 */
  readonly headless: boolean
  /** Web UI 静态资源目录。 */
  readonly webRoot: string
  /** 编辑权空闲倒计时的推进间隔（毫秒）。 */
  readonly idleTickMs: number
}

function readFlag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(`--${name}`)
  if (index < 0) return undefined
  return argv[index + 1]
}

/** 读取或创建持久化 token，保证核心重启后 MCP 客户端配置仍然有效。 */
export function readOrCreateToken(workspace: string, env: NodeJS.ProcessEnv = process.env): string {
  if (typeof env.PAS_TOKEN === 'string' && env.PAS_TOKEN.length > 0) return env.PAS_TOKEN
  const file = path.join(workspace, '.pas-token')
  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf8').trim()
    if (existing.length > 0) return existing
  }
  const token = `pas-${randomBytes(18).toString('hex')}`
  try {
    writeFileSync(file, `${token}\n`, 'utf8')
  } catch {
    // 只读工作区也能启动：退回进程内 token，调用方需要从日志里取。
  }
  return token
}

export function parseConfig(argv: readonly string[] = process.argv.slice(2), env = process.env): CoreConfig {
  const portText = readFlag(argv, 'port') ?? env.PAS_PORT ?? String(DEFAULT_MCP_PORT)
  const port = Number.parseInt(portText, 10)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError(`端口非法：${portText}`)
  }
  const workspace = path.resolve(readFlag(argv, 'workspace') ?? env.PAS_WORKSPACE ?? process.cwd())
  const host = readFlag(argv, 'host') ?? env.PAS_HOST ?? '127.0.0.1'
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new RangeError(`只允许绑定回环地址，收到：${host}`)
  }
  const token = readOrCreateToken(workspace, env)
  const webRoot = path.resolve(
    readFlag(argv, 'web-root') ?? env.PAS_WEB_ROOT ?? path.join(process.cwd(), 'apps', 'web', 'public'),
  )
  const idleTickMs = Number.parseInt(readFlag(argv, 'idle-tick-ms') ?? env.PAS_IDLE_TICK_MS ?? '5000', 10)
  return {
    workspace,
    host,
    port,
    token,
    headless: argv.includes('--headless') || env.PAS_HEADLESS === '1',
    webRoot,
    idleTickMs: Number.isFinite(idleTickMs) && idleTickMs > 0 ? idleTickMs : 5000,
  }
}

export function mcpUrl(config: CoreConfig): string {
  return `http://${config.host}:${config.port}/mcp`
}
