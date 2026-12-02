import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_MCP_PORT } from '@pas/protocol'

/**
 * 启动配置。
 *
 * 本核心**不持久化文档**：画作只存在于进程内存，进程结束即丢失；
 * 需要保留画面时调用 `export_png(directory)` 把 PNG 写到指定目录。
 *
 * 磁盘上只保留一份本地访问凭据（token），用于 DSH 与 Web 画布认证：
 *
 * ```
 * <dataDir>/.pas-token    本地 Bearer token（0600；首次启动生成）
 * ```
 *
 * 数据目录默认在平台配置目录（不在代码仓库内），可用
 * `--data-dir` / `PAS_DATA_DIR` 覆盖；`--workspace` / `PAS_WORKSPACE` 是旧别名。
 * 核心只绑定回环地址；token 只保护本机 HTTP 接口。
 */

export interface CoreConfig {
  /** 凭据目录：只存放 `.pas-token`，不保存任何画作。 */
  readonly dataDir: string
  /** 本地 Bearer token 文件。 */
  readonly tokenFile: string
  readonly host: string
  readonly port: number
  readonly token: string
  /** 只开 API 与 MCP，不提供 Web UI。 */
  readonly headless: boolean
  /** Web UI 静态资源目录（默认跟随本包位置，不依赖启动时的 cwd）。 */
  readonly webRoot: string
  /** 编辑权空闲倒计时的推进间隔（毫秒）。 */
  readonly idleTickMs: number
}

const APP_DIR_NAME = 'PixelAgentStudio'

/** 平台默认数据目录；不落在 cwd，避免插件仓库被运行时数据污染。 */
export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === 'win32') {
    const base = env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')
    return path.join(base, APP_DIR_NAME)
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', APP_DIR_NAME)
  }
  const base = env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share')
  return path.join(base, 'pixel-agent-studio')
}

/** Web UI 静态资源：相对本模块定位，`pnpm start` 从任何 cwd 启动都能找到。 */
export function defaultWebRoot(): string {
  return fileURLToPath(new URL('../../web/public/', import.meta.url))
}

function readFlag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(`--${name}`)
  if (index < 0) return undefined
  const value = argv[index + 1]
  return value === undefined || value.startsWith('--') ? undefined : value
}

/**
 * 读取或创建持久化 token。
 *
 * 优先级：`PAS_TOKEN`（临时覆盖，适合容器/CI）→ `<dataDir>/.pas-token` → 生成并落盘。
 * 落盘使用 0600，保证同一台机器上的其他用户读不到。
 */
function readOrCreateToken(dataDir: string, env: NodeJS.ProcessEnv = process.env): { token: string; tokenFile: string } {
  const tokenFile = path.join(dataDir, '.pas-token')
  if (typeof env.PAS_TOKEN === 'string' && env.PAS_TOKEN.length > 0) {
    return { token: env.PAS_TOKEN, tokenFile }
  }
  if (existsSync(tokenFile)) {
    const existing = readFileSync(tokenFile, 'utf8').trim()
    if (existing.length > 0) return { token: existing, tokenFile }
  }
  const token = `pas-${randomBytes(18).toString('hex')}`
  try {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(tokenFile, `${token}\n`, { encoding: 'utf8', mode: 0o600 })
  } catch {
    // 只读数据目录也能启动：退回进程内 token，调用方需要从启动日志里取。
  }
  return { token, tokenFile }
}

export function parseConfig(argv: readonly string[] = process.argv.slice(2), env = process.env): CoreConfig {
  const portText = readFlag(argv, 'port') ?? env.PAS_PORT ?? String(DEFAULT_MCP_PORT)
  const port = Number.parseInt(portText, 10)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError(`端口非法：${portText}`)
  }

  // --workspace 是旧参数名，保留为 --data-dir 的别名，避免已有启动脚本失效。
  const dataDirFlag = readFlag(argv, 'data-dir') ?? env.PAS_DATA_DIR ?? readFlag(argv, 'workspace') ?? env.PAS_WORKSPACE
  const dataDir = path.resolve(dataDirFlag ?? defaultDataDir(env))
  const host = readFlag(argv, 'host') ?? env.PAS_HOST ?? '127.0.0.1'
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new RangeError(`只允许绑定回环地址，收到：${host}`)
  }

  const { token, tokenFile } = readOrCreateToken(dataDir, env)
  const webRoot = path.resolve(readFlag(argv, 'web-root') ?? env.PAS_WEB_ROOT ?? defaultWebRoot())
  const idleTickMs = Number.parseInt(readFlag(argv, 'idle-tick-ms') ?? env.PAS_IDLE_TICK_MS ?? '5000', 10)
  return {
    dataDir,
    tokenFile,
    host,
    port,
    token,
    headless: argv.includes('--headless') || env.PAS_HEADLESS === '1',
    webRoot,
    idleTickMs: Number.isFinite(idleTickMs) && idleTickMs > 0 ? idleTickMs : 5000,
  }
}

export function mcpUrl(config: Pick<CoreConfig, 'host' | 'port'>): string {
  return `http://${config.host}:${config.port}/mcp`
}
