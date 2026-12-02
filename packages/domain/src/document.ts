import { DomainError } from './errors.ts'
import { MAX_DOCUMENT_DIMENSION, MAX_LAYERS, MIN_DOCUMENT_DIMENSION } from './limits.ts'
import {
  type Layer,
  createLayer,
  validateLayer,
} from './layer.ts'
import { type Palette, createPalette, validatePalette, DEFAULT_PALETTE_COLORS } from './palette.ts'
import type { Pixel } from './pixel.ts'
import type { Revision } from './revision.ts'
import type { SemanticNode } from './semantics.ts'
import { type Selection, createSelection } from './selection.ts'

/**
 * 文档：唯一权威状态。不可变值对象——任何写入都产生新的 DocumentState 与新 revision。
 */
export interface DocumentState {
  readonly id: string
  readonly width: number
  readonly height: number
  /** 从底到顶。 */
  readonly layers: readonly Layer[]
  readonly activeLayerId: string | null
  readonly palette: Palette
  readonly selection: Selection
  readonly nodes: readonly SemanticNode[]
  readonly revision: Revision
}

export interface CreateDocumentOptions {
  readonly id: string
  readonly width: number
  readonly height: number
  /** 背景色，默认全透明。 */
  readonly background?: Pixel
  readonly paletteColors?: readonly Pixel[]
  readonly layerId?: string
  /** 初始图层名，默认 "Layer 0"。 */
  readonly layerName?: string
}

export function validateDocumentSize(width: number, height: number): void {
  for (const [label, value] of [
    ['width', width],
    ['height', height],
  ] as const) {
    if (!Number.isInteger(value)) {
      throw new DomainError('INVALID_ARGUMENT', `${label} 必须是整数，收到 ${String(value)}`)
    }
    if (value < MIN_DOCUMENT_DIMENSION || value > MAX_DOCUMENT_DIMENSION) {
      throw new DomainError(
        'LIMIT_EXCEEDED',
        `${label} 必须在 ${MIN_DOCUMENT_DIMENSION}—${MAX_DOCUMENT_DIMENSION} 之间，收到 ${value}`,
      )
    }
  }
}

export function createDocument(options: CreateDocumentOptions): DocumentState {
  const { id, width, height } = options
  validateDocumentSize(width, height)
  const layer = createLayer({
    id: options.layerId ?? 'layer_0',
    width,
    height,
    name: options.layerName ?? 'Layer 0',
    fill: options.background ?? 0,
  })
  const palette = createPalette({
    id: 'palette_0',
    colors: options.paletteColors ?? DEFAULT_PALETTE_COLORS,
  })
  return {
    id,
    width,
    height,
    layers: [layer],
    activeLayerId: layer.id,
    palette,
    selection: createSelection('selection_0'),
    nodes: [],
    revision: 0,
  }
}

/** 深拷贝文档，供命令层在副本上应用修改后再替换（失败不留部分状态）。 */
export function cloneDocument(doc: DocumentState): DocumentState {
  return {
    ...doc,
    layers: doc.layers.map((layer) => ({ ...layer, pixels: new Uint32Array(layer.pixels) })),
    palette: { ...doc.palette, entries: doc.palette.entries.map((entry) => ({ ...entry })) },
    selection: { ...doc.selection },
    nodes: doc.nodes.map((node) => ({ ...node, layerIds: [...node.layerIds] })),
  }
}

export function validateDocument(doc: DocumentState): void {
  validateDocumentSize(doc.width, doc.height)
  if (doc.layers.length > MAX_LAYERS) {
    throw new DomainError('LIMIT_EXCEEDED', `图层数不得超过 ${MAX_LAYERS}`)
  }
  const seen = new Set<string>()
  for (const layer of doc.layers) {
    if (seen.has(layer.id)) {
      throw new DomainError('INVALID_ARGUMENT', `图层 ID 重复：${layer.id}`)
    }
    seen.add(layer.id)
    validateLayer(layer, doc.width, doc.height)
  }
  if (doc.layers.length > 0) {
    if (doc.activeLayerId === null) {
      throw new DomainError('INVALID_ARGUMENT', '文档有图层时必须有活动图层')
    }
    if (!seen.has(doc.activeLayerId)) {
      throw new DomainError('INVALID_ARGUMENT', `活动图层不存在：${doc.activeLayerId}`)
    }
  } else if (doc.activeLayerId !== null) {
    throw new DomainError('INVALID_ARGUMENT', '文档没有图层时活动图层必须为 null')
  }
  validatePalette(doc.palette)
  const selection = doc.selection.bounds
  if (selection !== null) {
    if (selection.width <= 0 || selection.height <= 0) {
      throw new DomainError('INVALID_ARGUMENT', '选区边界不能为空（空选择应使用 null）')
    }
    if (
      selection.x < 0 ||
      selection.y < 0 ||
      selection.x + selection.width > doc.width ||
      selection.y + selection.height > doc.height
    ) {
      throw new DomainError('INVALID_ARGUMENT', '选区边界必须位于文档内')
    }
  }
  if (!Number.isInteger(doc.revision) || doc.revision < 0) {
    throw new DomainError('INVALID_ARGUMENT', `revision 必须是非负整数，收到 ${String(doc.revision)}`)
  }
}

export function findLayer(doc: DocumentState, layerId: string): Layer | undefined {
  return doc.layers.find((layer) => layer.id === layerId)
}

export function activeLayer(doc: DocumentState): Layer | undefined {
  return doc.activeLayerId === null ? undefined : findLayer(doc, doc.activeLayerId)
}

/** 可见图层的合成顺序：从底到顶。 */
export function compositingOrder(doc: DocumentState): readonly Layer[] {
  return doc.layers.filter((layer) => layer.visible)
}
