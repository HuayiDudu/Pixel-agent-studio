import {
  DomainError,
  isDomainError,
  packRgba,
  type ActorIdentity,
  type Pixel,
  type Revision,
} from '@pas/domain'
import { resolveColor, type ColorInput, type DocumentService, type PlanStepStatus } from '@pas/application'
import { getTool, LIMITS, PROTOCOL_VERSION, type MachineError } from '@pas/protocol'
import { ZodError } from 'zod'
import { decodePng, pixelsToRgbaBase64 } from '@pas/projection'
import { ObservationService, type ObservationRequest } from './observation.ts'
import type { McpServerOptions } from './types.ts'

/**
 * 工具分发（L1）。
 *
 * 职责边界：zod 结构校验 → 交给 L3/L2 → 把结果包成 MCP 内容块。
 * 它不判断业务规则（容量、版本、编辑权都是 L3 的），也不改写下层错误码（R1）。
 */

export type ContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string }

export interface ToolCallOutcome {
  readonly structured: Record<string, unknown>
  readonly content: readonly ContentBlock[]
  readonly isError: boolean
}

function toMachineError(error: unknown): MachineError {
  if (isDomainError(error)) return error.toMachineError()
  if (error instanceof ZodError) {
    return {
      code: 'INVALID_ARGUMENT',
      message: '参数校验失败',
      retryable: false,
      details: { issues: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })) },
    }
  }
  if (error instanceof Error) {
    return { code: 'INTERNAL_ERROR', message: error.message.slice(0, 512), retryable: false }
  }
  return { code: 'INTERNAL_ERROR', message: '未知错误', retryable: false }
}

function failure(error: unknown): ToolCallOutcome {
  const machine = toMachineError(error)
  return {
    structured: { error: machine },
    content: [{ type: 'text', text: JSON.stringify(machine) }],
    isError: true,
  }
}

/** 租约的 wire 形状：只包含契约里声明的字段（outputSchema 是 strict 的）。 */
function wireLease(lease: {
  holder: 'user' | 'agent' | 'none'
  generation: number
  state: 'idle' | 'writing' | 'handoff' | 'closed'
  requestId?: string
}): Record<string, unknown> {
  return {
    holder: lease.holder,
    generation: lease.generation,
    state: lease.state,
    ...(lease.requestId === undefined ? {} : { requestId: lease.requestId }),
  }
}

function success(structured: Record<string, unknown>, extra: readonly ContentBlock[] = []): ToolCallOutcome {
  return {
    structured,
    content: [{ type: 'text', text: JSON.stringify(structured) }, ...extra],
    isError: false,
  }
}

const ENVELOPE_KEYS = ['documentId', 'operationId', 'baseRevision'] as const

export class ToolDispatcher {
  readonly #service: DocumentService
  readonly #observation: ObservationService
  readonly #options: McpServerOptions

  constructor(service: DocumentService, observation: ObservationService, options: McpServerOptions = {}) {
    this.#service = service
    this.#observation = observation
    this.#options = options
  }

  get observation(): ObservationService {
    return this.#observation
  }

  async call(name: string, rawArgs: unknown, actor: ActorIdentity): Promise<ToolCallOutcome> {
    const tool = getTool(name)
    if (!tool) {
      return failure(new DomainError('INVALID_ARGUMENT', `未知工具：${name}`))
    }
    let args: Record<string, unknown>
    try {
      args = tool.input.parse(rawArgs ?? {}) as Record<string, unknown>
    } catch (error) {
      return failure(error)
    }
    try {
      return await this.#dispatch(name, args, actor)
    } catch (error) {
      return failure(error)
    }
  }

  async #dispatch(name: string, args: Record<string, unknown>, actor: ActorIdentity): Promise<ToolCallOutcome> {
    switch (name) {
      case 'get_capabilities':
        return this.#capabilities()
      case 'create_document':
        return this.#create(args, actor)
      case 'open_document':
        return this.#open(args)
      case 'save_document':
        return this.#save(args)
      case 'close_document':
        return this.#close(args)
      case 'get_observation':
        return this.#observe(args)
      case 'get_events':
        return this.#events(args)
      case 'acquire_edit_control':
        return this.#acquire(args, actor)
      case 'release_edit_control':
        return this.#release(args, actor)
      case 'update_plan':
        return this.#updatePlan(args, actor)
      case 'cancel_task':
        return this.#cancelTask(args)
      case 'export_png':
        return this.#export(args)
      case 'import_png':
        return this.#import(args, actor)
      default:
        return this.#submitCommand(name, args, actor)
    }
  }

  #capabilities(): ToolCallOutcome {
    return success({
      protocolVersion: PROTOCOL_VERSION,
      limits: { ...LIMITS },
      visual: this.#options.visual ?? { mode: 'image+structure', supported: true },
      ...(this.#options.host === undefined ? {} : { host: this.#options.host }),
    })
  }

  async #create(args: Record<string, unknown>, actor: ActorIdentity): Promise<ToolCallOutcome> {
    const palette = Array.isArray(args.palette)
      ? (args.palette as ColorInput[]).map((color) => resolveColor(color))
      : undefined
    const background = args.background === undefined ? undefined : resolveColor(args.background as ColorInput)
    const hook = this.#options.hooks?.createDocument
    const created = hook
      ? await hook({
          operationId: String(args.operationId),
          width: Number(args.width),
          height: Number(args.height),
          actor,
          ...(background === undefined ? {} : { background }),
          ...(palette === undefined ? {} : { palette }),
          ...(args.layerName === undefined ? {} : { layerName: String(args.layerName) }),
          ...(args.projectId === undefined ? {} : { projectId: String(args.projectId) }),
        })
      : await this.#service.create({
          operationId: String(args.operationId),
          width: Number(args.width),
          height: Number(args.height),
          actor,
          ...(background === undefined ? {} : { background }),
          ...(palette === undefined ? {} : { palette }),
          ...(args.layerName === undefined ? {} : { layerName: String(args.layerName) }),
          ...(args.projectId === undefined ? {} : { projectId: String(args.projectId) }),
        })
    return success({ ...created })
  }

  async #open(args: Record<string, unknown>): Promise<ToolCallOutcome> {
    const hook = this.#options.hooks?.openProject
    if (!hook) {
      return failure(new DomainError('INVALID_ARGUMENT', '当前部署未配置项目打开能力'))
    }
    return success({ ...(await hook(String(args.projectId))) })
  }

  async #save(args: Record<string, unknown>): Promise<ToolCallOutcome> {
    const documentId = String(args.documentId)
    const saved = await this.#service.save(documentId)
    const document = this.#service.session(documentId).document
    return success({
      documentId,
      persistedRevision: saved.persistedRevision,
      ...(document.revision === saved.persistedRevision ? { savedAt: new Date().toISOString() } : {}),
    })
  }

  async #close(args: Record<string, unknown>): Promise<ToolCallOutcome> {
    const documentId = String(args.documentId)
    await this.#service.close(documentId)
    return success({ documentId, closed: true })
  }

  #observe(args: Record<string, unknown>): ToolCallOutcome {
    const request: ObservationRequest = {
      documentId: String(args.documentId),
      ...(args.revision === undefined ? {} : { revision: Number(args.revision) }),
      ...(args.scales === undefined ? {} : { scales: args.scales as ObservationRequest['scales'] }),
      ...(args.region === undefined ? {} : { region: args.region as ObservationRequest['region'] }),
      ...(args.layerIds === undefined ? {} : { layerIds: args.layerIds as readonly string[] }),
      ...(args.treeDepth === undefined ? {} : { treeDepth: Number(args.treeDepth) }),
      ...(args.inlineImages === undefined ? {} : { inlineImages: Boolean(args.inlineImages) }),
      ...(args.includeEditorTree === undefined ? {} : { includeEditorTree: Boolean(args.includeEditorTree) }),
    }
    const observed = this.#observation.observe(request)
    const images: ContentBlock[] = observed.images.map((image) => ({
      type: 'image',
      data: Buffer.from(image.png).toString('base64'),
      mimeType: 'image/png',
    }))
    return success(observed.structured, images)
  }

  #events(args: Record<string, unknown>): ToolCallOutcome {
    const documentId = String(args.documentId)
    const afterSeq = args.afterSeq === undefined ? 0 : Number(args.afterSeq)
    const limit = args.limit === undefined ? LIMITS.defaultEventPageSize : Number(args.limit)
    const page = this.#service.events(documentId, afterSeq, limit)
    if (page.gap) {
      return failure(
        new DomainError('EVENT_GAP', '事件游标已失效，请全量重新观察', {
          requestedAfterSeq: afterSeq,
        }),
      )
    }
    return success({
      events: page.events.map((entry) => ({
        seq: entry.seq,
        revision: 'revision' in entry.event ? entry.event.revision : 0,
        type: entry.event.type,
        ...('operationId' in entry.event ? { operationId: entry.event.operationId } : {}),
        ...('actor' in entry.event ? { actor: entry.event.actor } : {}),
        ...('changedBounds' in entry.event ? { changedBounds: entry.event.changedBounds } : {}),
      })),
      nextSeq: page.nextSeq,
      hasMore: page.hasMore,
    })
  }

  async #acquire(args: Record<string, unknown>, actor: ActorIdentity): Promise<ToolCallOutcome> {
    const outcome = await this.#service.leases.acquire({
      documentId: String(args.documentId),
      operationId: String(args.operationId),
      baseRevision: Number(args.baseRevision),
      actor,
      ...(args.waitMs === undefined ? {} : { waitMs: Number(args.waitMs) }),
    })
    if (!outcome.granted) return failure(outcome.error)
    return success({ granted: true, lease: wireLease(outcome.lease) })
  }

  async #release(args: Record<string, unknown>, actor: ActorIdentity): Promise<ToolCallOutcome> {
    const lease = await this.#service.leases.release({
      documentId: String(args.documentId),
      operationId: String(args.operationId),
      baseRevision: Number(args.baseRevision),
      actor,
    })
    return success({ lease: wireLease(lease) })
  }

  #updatePlan(args: Record<string, unknown>, actor: ActorIdentity): ToolCallOutcome {
    const documentId = String(args.documentId)
    const session = this.#service.session(documentId)
    const steps = (args.steps as { id: string; title: string; status?: PlanStepStatus }[]).map((step) => ({
      id: step.id,
      title: step.title,
      ...(step.status === undefined ? {} : { status: step.status }),
    }))
    this.#service.updatePlan(
      documentId,
      {
        planId: String(args.planId),
        goal: String(args.goal),
        steps,
        ...(args.currentStepId === undefined ? {} : { currentStepId: args.currentStepId as string | null }),
      },
      actor,
    )
    return success({
      ok: true,
      documentId,
      operationId: String(args.operationId),
      committed: true,
      baseRevision: Number(args.baseRevision),
      revision: session.revision,
    })
  }

  #cancelTask(args: Record<string, unknown>): ToolCallOutcome {
    const documentId = String(args.documentId)
    const session = this.#service.session(documentId)
    this.#service.cancelTask(
      documentId,
      String(args.taskId),
      args.mode as 'after-current' | 'rollback-current',
    )
    return success({
      ok: true,
      documentId,
      operationId: String(args.operationId),
      committed: true,
      baseRevision: Number(args.baseRevision),
      revision: session.revision,
    })
  }

  async #export(args: Record<string, unknown>): Promise<ToolCallOutcome> {
    const documentId = String(args.documentId)
    const session = this.#service.session(documentId)
    const revision: Revision = args.revision === undefined ? session.revision : Number(args.revision)
    // 资源 URI 与字节由视图缓存统一生成；落盘是可选钩子，失败不回滚已生成的导出。
    const exported = this.#observation.putExport(documentId, revision)
    const hook = this.#options.hooks?.writeExport
    if (hook) {
      await hook(documentId, revision, exported.png)
    }
    return success({
      documentId,
      revision,
      resourceUri: exported.resourceUri,
      bytes: exported.bytes,
    })
  }

  async #import(args: Record<string, unknown>, actor: ActorIdentity): Promise<ToolCallOutcome> {
    const uri = String(args.resourceUri)
    // L1 用 A2 解析受管资源 → RGBA → 交给应用层 import_pixels（导入的像素不带物体语义）。
    const resource = this.#observation.readResource(uri)
    const decoded = decodePng(resource.bytes)
    const result = await this.#service.submit(
      'import_pixels',
      {
        documentId: String(args.documentId),
        operationId: String(args.operationId),
        baseRevision: Number(args.baseRevision),
        payload: {
          pixels: pixelsToRgbaBase64(decoded.pixels),
          width: decoded.width,
          height: decoded.height,
          fit: 'error',
          asNewLayer: Boolean(args.asNewLayer),
        },
      },
      actor,
    )
    const document = this.#service.session(String(args.documentId)).document
    return {
      ...success({ ...result, layerId: document.activeLayerId ?? undefined }),
      isError: !result.ok,
    }
  }

  async #submitCommand(name: string, args: Record<string, unknown>, actor: ActorIdentity): Promise<ToolCallOutcome> {
    const payload: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(args)) {
      if ((ENVELOPE_KEYS as readonly string[]).includes(key)) continue
      payload[key] = value
    }
    const result = await this.#service.submit(
      name,
      {
        documentId: String(args.documentId),
        operationId: String(args.operationId),
        baseRevision: Number(args.baseRevision),
        payload,
      },
      actor,
    )
    return { ...success({ ...result }), isError: !result.ok }
  }
}

/** 供组合根把颜色字符串转成像素值（create_document 的 background/palette）。 */
export function colorToPixel(input: ColorInput): Pixel {
  return resolveColor(input)
}

/** 供组合根构造 actor：连接身份由传输层决定，不接受 payload 伪造。 */
export function actorFor(connectionId: string): ActorIdentity {
  return { kind: 'agent', id: connectionId }
}

export type { Revision }
export { packRgba }
