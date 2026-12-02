import {
  DomainError,
  clampBoundsToCanvas,
  isEmptyBounds,
  type Bounds,
  type DocumentState,
} from '@pas/domain'
import {
  compositeLayers,
  cropPixels,
  fitScaleFactor,
  hashJson,
  scaleNearestNeighbor,
} from '@pas/kernel'
import { encodePng } from './png.ts'

/**
 * 视图投影（A2）：同一 revision + 同一选项 → 同一 PNG 字节。
 *
 * 三个不变量（PRD-F-012 / 开发文档 §6）：
 * - 只做最近邻整数倍，不引入新颜色；
 * - `fit` 解析为"长边不超过 512 的最大整数倍"，并在结果里回传解析后的整数；
 * - 缓存键只由规范选项决定，不含凭据与文件路径。
 */

export type ScaleSpec = 1 | 2 | 4 | 8 | 'fit'

export interface ViewSpec {
  readonly scale: ScaleSpec
  readonly region?: Bounds
  readonly layerIds?: readonly string[]
}

export interface RenderedView {
  /** 解析后的整数倍。 */
  readonly scale: number
  readonly bounds: Bounds
  readonly width: number
  readonly height: number
  readonly png: Uint8Array
}

export function resolveViewScale(scale: ScaleSpec, width: number, height: number): number {
  if (scale === 'fit') return fitScaleFactor(width, height, 512)
  if (![1, 2, 4, 8].includes(scale)) {
    throw new DomainError('INVALID_ARGUMENT', `不支持的尺度：${String(scale)}`)
  }
  return scale
}

export function renderView(document: DocumentState, spec: ViewSpec): RenderedView {
  const requested = spec.region ?? { x: 0, y: 0, width: document.width, height: document.height }
  const bounds = clampBoundsToCanvas(requested, document.width, document.height)
  if (isEmptyBounds(bounds)) {
    throw new DomainError('INVALID_ARGUMENT', '观察区域为空或超出画布')
  }
  const layers =
    spec.layerIds === undefined
      ? document.layers
      : document.layers.filter((layer) => spec.layerIds!.includes(layer.id))
  if (layers.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '没有可用于投影的图层')
  }
  const composite = compositeLayers(layers, document.width, document.height)
  const cropped = cropPixels(composite, document.width, document.height, bounds)
  const factor = resolveViewScale(spec.scale, cropped.width, cropped.height)
  const scaled = scaleNearestNeighbor(cropped.pixels, cropped.width, cropped.height, factor)
  return {
    scale: factor,
    bounds,
    width: scaled.width,
    height: scaled.height,
    png: encodePng(scaled.width, scaled.height, scaled.pixels),
  }
}

/** 规范选项哈希：同 revision、同尺度、同区域、同图层集合 → 同一个 key。 */
export function viewKey(document: DocumentState, spec: RenderedViewSpecInput): string {
  const bounds = spec.region ?? { x: 0, y: 0, width: document.width, height: document.height }
  return hashJson({
    revision: document.revision,
    documentId: document.id,
    scale: spec.scale,
    region: bounds,
    layerIds: spec.layerIds === undefined ? null : [...spec.layerIds],
  })
}

type RenderedViewSpecInput = ViewSpec

export interface CachedView extends RenderedView {
  readonly key: string
  readonly revision: number
}

/**
 * 视图缓存：按 key 复用编码结果，超容量淘汰最旧。
 * 只缓存 PNG 字节，不缓存文档对象——文档状态永远以内核为准。
 */
export class ViewCache {
  readonly #entries = new Map<string, CachedView>()
  readonly #limit: number

  constructor(limit = 64) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError('缓存容量必须是正整数')
    this.#limit = limit
  }

  get size(): number {
    return this.#entries.size
  }

  get(key: string): CachedView | undefined {
    return this.#entries.get(key)
  }

  set(key: string, view: RenderedView, revision: number): CachedView {
    if (this.#entries.size >= this.#limit) {
      const oldest = this.#entries.keys().next()
      if (!oldest.done) this.#entries.delete(oldest.value)
    }
    const cached: CachedView = { ...view, key, revision }
    this.#entries.set(key, cached)
    return cached
  }

  clear(): void {
    this.#entries.clear()
  }
}
