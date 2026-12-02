import { readFile, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import path from 'node:path'
import { DomainError, isDomainError, type ActorIdentity, type MachineError, type Pixel } from '@pas/domain'
import { decodePng, pixelsToRgbaBase64, renderView } from '@pas/projection'
import { createMcpHttpHandler } from '@pas/mcp-server'
import type { CoreConfig } from './config.ts'
import type { ProjectManager } from './project.ts'

/**
 * 本地 HTTP 边界（L1）。
 *
 * - `POST /mcp`：MCP Streamable HTTP（需要 token）；
 * - `/api/*`：给 Web UI 的本地 REST（需要 token，浏览器由页面注入）；
 * - `/`：静态页面。
 *
 * 只绑定回环地址（config 已校验），不提供远程访问。
 */

const USER: ActorIdentity = { kind: 'user', id: 'web-ui' }

function toMachineError(error: unknown): MachineError {
  if (isDomainError(error)) return error.toMachineError()
  if (error instanceof Error) {
    return { code: 'INTERNAL_ERROR', message: error.message.slice(0, 512), retryable: false }
  }
  return { code: 'INTERNAL_ERROR', message: '未知错误', retryable: false }
}

function statusFor(error: MachineError): number {
  switch (error.code) {
    case 'DOCUMENT_NOT_FOUND':
      return 404
    case 'REVISION_CONFLICT':
    case 'LEASE_HELD':
    case 'LEASE_LOST':
    case 'IDEMPOTENT_MISMATCH':
      return 409
    case 'INVALID_ARGUMENT':
      return 400
    case 'LIMIT_EXCEEDED':
      return 413
    default:
      return 500
  }
}

async function readRawBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer))
  }
  return Buffer.concat(chunks)
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer))
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  return text.length === 0 ? undefined : JSON.parse(text)
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

function sendPng(res: ServerResponse, bytes: Uint8Array): void {
  res.writeHead(200, { 'content-type': 'image/png', 'content-length': bytes.byteLength, 'cache-control': 'no-store' })
  res.end(Buffer.from(bytes))
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
}

export function createCoreServer(manager: ProjectManager, config: CoreConfig): Server {
  const mcpHandler = createMcpHttpHandler(manager.service, {
    actorId: 'mcp-agent',
    visual: { mode: 'image+structure', supported: true },
    hooks: {
      openProject: (projectId) => manager.open(projectId),
      // MCP 创建的文档也必须有独立项目目录，否则会共用 default 并互相覆盖清单。
      createDocument: async (input) => {
        const created = await manager.create({
          operationId: input.operationId,
          width: input.width,
          height: input.height,
          actor: input.actor,
          ...(input.background === undefined ? {} : { background: input.background as Pixel }),
          ...(input.palette === undefined ? {} : { paletteColors: input.palette as readonly Pixel[] }),
          ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
        })
        return {
          documentId: created.documentId,
          revision: created.revision,
          width: created.width,
          height: created.height,
        }
      },
      writeExport: async (documentId, revision, png) => {
        const file = await manager.writeExport(documentId, revision, png)
        return { file }
      },
    },
  })

  function authorized(req: IncomingMessage, url: URL): boolean {
    const header = req.headers.authorization
    if (typeof header === 'string' && header === `Bearer ${config.token}`) return true
    // 浏览器页面用自定义头（同源 fetch 可以设置），避免 token 出现在地址栏与日志里。
    const custom = req.headers['x-pas-token']
    if (typeof custom === 'string' && custom === config.token) return true
    return url.searchParams.get('token') === config.token
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${config.host}:${config.port}`)
    const pathname = url.pathname

    if (pathname === '/mcp') {
      if (!authorized(req, url)) return sendJson(res, 401, { error: 'missing or invalid token' })
      await mcpHandler(req, res)
      return
    }

    if (pathname === '/' || pathname === '/index.html') {
      await serveStatic(res, config.webRoot, 'index.html', config.token)
      return
    }
    if (pathname.startsWith('/static/')) {
      await serveStatic(res, config.webRoot, pathname.slice('/static/'.length), config.token)
      return
    }

    if (pathname.startsWith('/api/')) {
      if (!authorized(req, url)) return sendJson(res, 401, { error: 'missing or invalid token' })
      const handled = await handleApi(req, res, url, manager)
      if (!handled) sendJson(res, 404, { error: `unknown route: ${pathname}` })
      return
    }

    sendJson(res, 404, { error: `not found: ${pathname}` })
  }

  return createServer((req, res) => {
    void route(req, res).catch((error: unknown) => {
      const machine = toMachineError(error)
      sendJson(res, statusFor(machine), { error: machine })
    })
  })
}

async function serveStatic(res: ServerResponse, rootDir: string, relative: string, token: string): Promise<void> {
  const root = path.resolve(rootDir)
  const file = path.resolve(root, relative)
  // 只允许 root 以内的文件：resolve 之后再比较，避免 `..`、盘符与大小写绕过。
  if (file !== root && !file.startsWith(root + path.sep)) {
    sendJson(res, 403, { error: 'path traversal rejected' })
    return
  }
  try {
    const info = await stat(file)
    if (!info.isFile()) throw new Error('not a file')
    const content = await readFile(file)
    const type = CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream'
    if (path.extname(file) === '.html') {
      // 只在页面里注入本地会话凭据，不让用户手工复制 token。
      // 占位符必须与变量名区分，否则会把 window.__PAS_TOKEN__ 这个标识符一起替换掉。
      const html = content.toString('utf8').replace('__PAS_TOKEN_VALUE__', () => token)
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
      res.end(html)
      return
    }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
    res.end(content)
  } catch {
    sendJson(res, 404, { error: `missing static file: ${relative}` })
  }
}

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  manager: ProjectManager,
): Promise<boolean> {
  const method = req.method ?? 'GET'
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0)
  // /api/...
  const [, resource, ...rest] = segments

  // Web UI 用来显示真实的保存位置；不含 token。
  if (resource === 'info' && method === 'GET') {
    sendJson(res, 200, {
      dataDir: manager.config.dataDir,
      projectsDir: manager.config.projectsDir,
      exportsDir: manager.config.exportsDir,
      mcpUrl: `http://${manager.config.host}:${manager.config.port}/mcp`,
      headless: manager.config.headless,
    })
    return true
  }

  if (resource === 'projects' && method === 'GET') {
    sendJson(res, 200, { projects: await manager.listProjects() })
    return true
  }

  if (resource === 'projects' && method === 'POST' && rest.length === 2 && rest[1] === 'open') {
    const opened = await manager.open(rest[0]!)
    sendJson(res, 200, opened)
    return true
  }

  if (resource === 'documents' && method === 'POST' && rest.length === 0) {
    const body = (await readBody(req)) as {
      width?: number
      height?: number
      projectId?: string
      background?: number
    } | undefined
    if (body === undefined || typeof body.width !== 'number' || typeof body.height !== 'number') {
      throw new DomainError('INVALID_ARGUMENT', '创建文档需要 width 与 height')
    }
    const created = await manager.create({
      width: body.width,
      height: body.height,
      actor: USER,
      ...(body.projectId === undefined ? {} : { projectId: body.projectId }),
      ...(body.background === undefined ? {} : { background: body.background }),
    })
    sendJson(res, 200, created)
    return true
  }

  const documentId = rest[0]
  if (resource === 'documents' && documentId !== undefined) {
    const session = manager.service.session(documentId)
    const action = rest[1]

    if (action === undefined && method === 'GET') {
      const document = session.document
      sendJson(res, 200, {
        documentId: document.id,
        revision: document.revision,
        width: document.width,
        height: document.height,
        activeLayerId: document.activeLayerId,
        layers: document.layers.map((layer) => ({
          id: layer.id,
          name: layer.name,
          visible: layer.visible,
          opacity: layer.opacity,
          active: layer.id === document.activeLayerId,
        })),
        selection: document.selection.bounds,
        palette: document.palette,
        lease: manager.service.leases.current(documentId),
        plan: manager.service.currentPlan(documentId),
        task: manager.service.currentTask(documentId),
        persistedRevision: session.persistedRevision,
        dirty: session.isDirty,
      })
      return true
    }

    if (action === 'commands' && method === 'POST') {
      const body = (await readBody(req)) as {
        command: string
        operationId: string
        baseRevision: number
        payload: Record<string, unknown>
      }
      const result = await manager.service.submit(
        body.command,
        {
          documentId,
          operationId: body.operationId,
          baseRevision: body.baseRevision,
          payload: body.payload ?? {},
        },
        USER,
      )
      sendJson(res, result.ok ? 200 : statusFor(result.error ?? { code: 'INTERNAL_ERROR', message: '' }), result)
      return true
    }

    if (action === 'lease' && method === 'POST') {
      const body = (await readBody(req)) as {
        action: 'takeover' | 'release'
        operationId: string
        baseRevision: number
      }
      if (body.action === 'takeover') {
        const outcome = await manager.service.leases.acquire({
          documentId,
          operationId: body.operationId,
          baseRevision: body.baseRevision,
          actor: USER,
        })
        sendJson(res, outcome.granted ? 200 : 409, outcome)
        return true
      }
      const lease = await manager.service.leases.release({
        documentId,
        operationId: body.operationId,
        baseRevision: body.baseRevision,
        actor: USER,
      })
      sendJson(res, 200, { lease })
      return true
    }

    if (action === 'events' && method === 'GET') {
      const afterSeq = Number.parseInt(url.searchParams.get('afterSeq') ?? '0', 10)
      const limit = Number.parseInt(url.searchParams.get('limit') ?? '50', 10)
      const page = manager.service.events(documentId, Number.isFinite(afterSeq) ? afterSeq : 0, Number.isFinite(limit) ? limit : 50)
      sendJson(res, 200, {
        events: page.events.map((entry) => entry.event),
        nextSeq: page.nextSeq,
        hasMore: page.hasMore,
        gap: page.gap,
      })
      return true
    }

    if (action === 'render.png' && method === 'GET') {
      const scale = Number.parseInt(url.searchParams.get('scale') ?? '1', 10)
      const view = renderView(session.document, { scale: scale === 2 || scale === 4 || scale === 8 ? scale : 1 })
      sendPng(res, view.png)
      return true
    }

    if (action === 'import' && method === 'POST') {
      const bytes = await readRawBody(req)
      const decoded = decodePng(new Uint8Array(bytes))
      const fitParam = url.searchParams.get('fit') ?? 'error'
      const fit = fitParam === 'crop' || fitParam === 'scale-nearest' ? fitParam : 'error'
      const baseRevision = Number.parseInt(url.searchParams.get('baseRevision') ?? String(session.document.revision), 10)
      const result = await manager.service.submit(
        'import_pixels',
        {
          documentId,
          operationId: `op_import_${Date.now().toString(36)}`,
          baseRevision: Number.isFinite(baseRevision) ? baseRevision : session.document.revision,
          payload: {
            pixels: pixelsToRgbaBase64(decoded.pixels),
            width: decoded.width,
            height: decoded.height,
            fit,
            asNewLayer: true,
          },
        },
        USER,
      )
      sendJson(res, result.ok ? 200 : 409, result)
      return true
    }

    if (action === 'export' && method === 'POST') {
      const body = (await readBody(req)) as { directory?: string } | undefined
      const rendered = manager.renderPng(documentId)
      const directory = body?.directory?.trim()
      const file = directory
        ? await manager.exportToDirectory(documentId, rendered.revision, rendered.png, directory)
        : await manager.writeExport(documentId, rendered.revision, rendered.png)
      sendJson(res, 200, { file, revision: rendered.revision, bytes: rendered.png.byteLength })
      return true
    }

    if (action === 'save' && method === 'POST') {
      const saved = await manager.save(documentId)
      sendJson(res, 200, saved)
      return true
    }

    if (action === 'close' && method === 'POST') {
      await manager.close(documentId)
      sendJson(res, 200, { closed: true })
      return true
    }
  }

  return false
}
