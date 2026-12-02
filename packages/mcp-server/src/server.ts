import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import type { DocumentService } from '@pas/application'
import { buildToolJsonSchemas } from '@pas/protocol'
import { ToolDispatcher } from './dispatch.ts'
import { ObservationService } from './observation.ts'
import { DEFAULT_ACTOR_ID, type McpServerOptions } from './types.ts'

/**
 * MCP 边界（L1）。
 *
 * 工具清单直接来自**冻结的 JSON Schema**（`packages/protocol` 的快照），
 * 不让 SDK 自动从 zod 生成，避免"运行时 Schema 与已评审契约不一致"。
 */

export interface PasMcpServer {
  readonly server: Server
  readonly dispatcher: ToolDispatcher
  readonly observation: ObservationService
}

/**
 * L1 的共享运行时：视图缓存必须跨请求存活，否则 resources/read 读不到上一次观察的图。
 * 每个传输连接可以新建 `Server`，但 dispatcher / observation 必须复用同一个实例。
 */
export interface PasMcpRuntime {
  readonly dispatcher: ToolDispatcher
  readonly observation: ObservationService
}

export function createMcpRuntime(service: DocumentService, options: McpServerOptions = {}): PasMcpRuntime {
  const observation = new ObservationService(service, options)
  return { observation, dispatcher: new ToolDispatcher(service, observation, options) }
}

const TOOL_JSON = buildToolJsonSchemas()

function toolList() {
  return TOOL_JSON.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema,
    annotations: {
      title: tool.title,
      readOnlyHint: tool.kind === 'read',
    },
  }))
}

export function createPasMcpServer(
  service: DocumentService,
  options: McpServerOptions = {},
  runtime: PasMcpRuntime = createMcpRuntime(service, options),
): PasMcpServer {
  const observation = runtime.observation
  const dispatcher = runtime.dispatcher
  const actor = { kind: 'agent' as const, id: options.actorId ?? DEFAULT_ACTOR_ID }

  const server = new Server(
    { name: 'pixel-agent-studio', version: '0.1.0' },
    { capabilities: { tools: {}, resources: {} } },
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolList() }))

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const outcome = await dispatcher.call(request.params.name, request.params.arguments ?? {}, actor)
    // 失败时不返回 structuredContent：outputSchema 是 strict 的，错误对象不符合成功形状，
    // 客户端会因 schema 校验失败而看不到错误文本。错误语义放在 content 的 MachineError JSON 里。
    const result = {
      content: outcome.content,
      ...(outcome.isError ? { isError: true } : { structuredContent: outcome.structured }),
    }
    return result as unknown as Record<string, unknown>
  })

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [] }))

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const resource = observation.readResource(request.params.uri)
    return {
      contents: [
        {
          uri: request.params.uri,
          mimeType: resource.mimeType,
          blob: Buffer.from(resource.bytes).toString('base64'),
        },
      ],
    }
  })

  return { server, dispatcher, observation }
}

export interface HttpHandlerOptions extends McpServerOptions {
  /** 传入时为有状态模式；默认无状态（每个请求一个 server 实例）。 */
  readonly sessionful?: boolean
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer))
  }
  if (chunks.length === 0) return undefined
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text.length === 0) return undefined
  return JSON.parse(text)
}

/**
 * 生成可直接挂到 node:http 的 MCP 请求处理器（POST /mcp）。
 *
 * 用无状态模式（每个请求新建 server + transport）：单用户本地服务不需要会话恢复，
 * 但也因此不提供服务端推送订阅——事件走 `get_events` 轮询（与开发文档 §7.3 一致）。
 */
export function createMcpHttpHandler(
  service: DocumentService,
  options: HttpHandlerOptions = {},
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  // 运行时只创建一次：视图缓存与工具分发必须跨请求共享。
  const runtime = createMcpRuntime(service, options)
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'MCP endpoint accepts POST only' }))
      return
    }
    let body: unknown
    const origin = req.headers.origin
    const allowed = options.sessionful ? new Set<string>() : undefined
    void allowed
    try {
      body = await readJsonBody(req)
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }))
      return
    }
    const pas = createPasMcpServer(service, options, runtime)
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: options.sessionful ? () => randomUUID() : undefined,
      enableJsonResponse: true,
    })
    void origin
    res.on('close', () => {
      void transport.close()
      void pas.server.close()
    })
    await pas.server.connect(transport)
    await transport.handleRequest(req, res, body)
  }
}
