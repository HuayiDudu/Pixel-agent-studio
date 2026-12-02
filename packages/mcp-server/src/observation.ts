import { DomainError, bounds as makeBounds, type ActorIdentity, type Bounds } from '@pas/domain'
import { ViewCache, buildPerceptionTree, renderView, viewKey, type ScaleSpec } from '@pas/projection'
import {
  RESOURCE_URI_PATTERN,
  LIMITS,
  exportResourceUri,
  viewResourceUri,
  type Limits,
} from '@pas/protocol'
import type { DocumentService } from '@pas/application'
import type { McpServerOptions } from './types.ts'

/**
 * 观察投影的组合（A2 在 L1 边界的使用方）。
 *
 * 三类投影共享 `documentId + revision`：
 * - 结构：感知树（只含已知事实）；
 * - 图像：最近邻 PNG，内联或资源链接；
 * - 诊断：图没生成出来时如实报告，不伪造"已观察成功"。
 */

export interface ObservationRequest {
  readonly documentId: string
  readonly revision?: number
  readonly scales?: readonly ScaleSpec[]
  readonly region?: Bounds
  readonly layerIds?: readonly string[]
  readonly treeDepth?: number
  readonly inlineImages?: boolean
  readonly includeEditorTree?: boolean
}

export interface ViewDescriptor {
  readonly scale: number
  readonly bounds: Bounds
  readonly bytes: number
  readonly resourceUri: string
  readonly inlineOmitted?: string
}

export interface ObservationResult {
  readonly structured: Record<string, unknown>
  readonly images: readonly { readonly scale: number; readonly png: Uint8Array }[]
}

export function limitsView(): Limits {
  return LIMITS
}

export class ObservationService {
  readonly #service: DocumentService
  readonly #cache: ViewCache
  readonly #options: McpServerOptions

  constructor(service: DocumentService, options: McpServerOptions) {
    this.#service = service
    this.#options = options
    this.#cache = new ViewCache(options.viewCacheSize ?? 64)
  }

  observe(request: ObservationRequest): ObservationResult {
    const session = this.#service.session(request.documentId)
    const document = session.document
    const revision = document.revision
    if (request.revision !== undefined && request.revision !== revision) {
      throw new DomainError(
        'SNAPSHOT_UNAVAILABLE',
        `只能观察当前缓存版本：请求 ${request.revision}，当前 ${revision}`,
        { requested: request.revision, current: revision },
      )
    }
    const inline = request.inlineImages ?? true
    const scales = request.scales ?? [1, 'fit']
    if (scales.length > LIMITS.maxScales) {
      throw new DomainError('LIMIT_EXCEEDED', `一次最多请求 ${LIMITS.maxScales} 个尺度`, {
        max: LIMITS.maxScales,
        requested: scales.length,
      })
    }
    const region = request.region
      ? makeBounds(request.region.x, request.region.y, request.region.width, request.region.height)
      : undefined

    const views: ViewDescriptor[] = []
    const images: { scale: number; png: Uint8Array }[] = []
    let inlineBudget = this.#options.maxInlineBytes ?? LIMITS.maxInlineImageBytes

    for (const scale of scales) {
      const spec = {
        scale,
        ...(region === undefined ? {} : { region }),
        ...(request.layerIds === undefined ? {} : { layerIds: request.layerIds }),
      }
      const key = viewKey(document, spec)
      const rendered = this.#cache.get(key) ?? this.#cache.set(key, renderView(document, spec), revision)
      const uri = viewResourceUri(document.id, revision, key)
      // 只返回契约声明的字段：图片本体走 MCP image 内容块，宽度高度可由 bounds×scale 推出。
      const view: {
        scale: number
        bounds: Bounds
        bytes: number
        resourceUri: string
        inlineOmitted?: string
      } = {
        scale: rendered.scale,
        bounds: rendered.bounds,
        bytes: rendered.png.byteLength,
        resourceUri: uri,
      }
      if (inline) {
        if (rendered.png.byteLength <= inlineBudget) {
          inlineBudget -= rendered.png.byteLength
          images.push({ scale: rendered.scale, png: rendered.png })
        } else {
          view.inlineOmitted = 'exceeded inline byte budget; use resource_link'
        }
      } else {
        view.inlineOmitted = 'inlineImages=false'
      }
      views.push(view)
    }

    const tree = buildPerceptionTree(document, {
      ...(request.treeDepth === undefined ? {} : { depth: request.treeDepth }),
      ...(request.includeEditorTree === undefined ? {} : { includeEditor: request.includeEditorTree }),
      lease: {
        holder: this.#service.leases.current(request.documentId).holder,
        state: this.#service.leases.current(request.documentId).state,
        generation: this.#service.leases.current(request.documentId).generation,
      },
    })

    const structured: Record<string, unknown> = {
      documentId: document.id,
      revision,
      visual: {
        mode: this.#options.visual?.mode ?? 'image+structure',
        supported: this.#options.visual?.supported ?? true,
        ...(this.#options.visual?.reason === undefined ? {} : { reason: this.#options.visual.reason }),
      },
      tree: { roots: tree.roots, truncated: tree.truncated, nodes: tree.nodes },
      views,
      document: {
        id: document.id,
        width: document.width,
        height: document.height,
        revision,
        layerCount: document.layers.length,
        activeLayerId: document.activeLayerId,
        layers: document.layers.map((layer) => ({
          id: layer.id,
          name: layer.name,
          visible: layer.visible,
          opacity: layer.opacity,
          active: layer.id === document.activeLayerId,
        })),
        selection: document.selection.bounds,
        palette: {
          activeEntryId: document.palette.activeEntryId,
          entries: document.palette.entries.map((entry) => ({
            id: entry.id,
            name: entry.name,
            color: `#${(entry.color >>> 0).toString(16).padStart(8, '0')}`,
          })),
        },
      },
      diagnostics: [],
    }
    return { structured, images }
  }


  /** resources/read：只接受白名单 URI，缓存里没有就明确报 SNAPSHOT_UNAVAILABLE。 */
  readResource(uri: string): { mimeType: 'image/png'; bytes: Uint8Array } {
    const match = RESOURCE_URI_PATTERN.exec(uri)
    if (!match) {
      throw new DomainError('INVALID_ARGUMENT', `不是受支持的资源 URI：${uri.slice(0, 128)}`)
    }
    const [, documentId, revisionText, kind, key] = match
    if (kind !== 'views' && kind !== 'exports') {
      throw new DomainError('INVALID_ARGUMENT', `不支持的资源类型：${kind}`)
    }
    const revision = Number.parseInt(revisionText ?? '', 10)
    if (!Number.isInteger(revision)) {
      throw new DomainError('INVALID_ARGUMENT', '资源 URI 的版本号非法')
    }
    const cached = this.#cache.get(key ?? '')
    if (!cached || cached.revision !== revision) {
      throw new DomainError('SNAPSHOT_UNAVAILABLE', '该版本的视图已过期或未缓存，请重新观察', {
        documentId,
        revision,
      })
    }
    return { mimeType: 'image/png', bytes: cached.png }
  }

  /** 导出用：把 1× 全画布视图放进缓存，返回资源 URI 与字节（调用方决定是否落盘）。 */
  putExport(
    documentId: string,
    revision: number,
  ): { resourceUri: string; bytes: number; png: Uint8Array } {
    const session = this.#service.session(documentId)
    const document = session.document
    if (document.revision !== revision) {
      throw new DomainError('SNAPSHOT_UNAVAILABLE', '导出版本与当前版本不一致', {
        requested: revision,
        current: document.revision,
      })
    }
    const spec = { scale: 1 as const }
    const key = viewKey(document, spec)
    const rendered = this.#cache.get(key) ?? this.#cache.set(key, renderView(document, spec), revision)
    return {
      resourceUri: exportResourceUri(documentId, revision, key),
      bytes: rendered.png.byteLength,
      png: rendered.png,
    }
  }

  actorForExport(): ActorIdentity {
    return { kind: 'agent', id: this.#options.actorId ?? 'mcp-client' }
  }
}
