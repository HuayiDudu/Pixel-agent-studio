import {
  DomainError,
  bounds as makeBounds,
  createSelection,
  type Bounds,
  type DocumentState,
  type Layer,
  type Palette,
  type PaletteEntry,
  type Selection,
  type SemanticNode,
} from '@pas/domain'
import type { EffectiveChange, JournalEntry } from '@pas/application'

/**
 * 项目文件格式（A1）。
 *
 * 像素一律编码为 **RGBA 字节序列再 base64**，不用 Uint32Array 的原始字节：
 * 后者会随平台字节序变化，换机器读同一份项目就会串色。
 *
 * 所有结构都带 `formatVersion`，格式变更必须先升级版本再写迁移。
 */
export const FORMAT_VERSION = 1

export interface RegionWriteDto {
  readonly layerId: string
  readonly bounds: Bounds
  readonly after: string
}

export type ChangeDto =
  | { readonly kind: 'pixels'; readonly regions: readonly RegionWriteDto[]; readonly selection?: Selection }
  | { readonly kind: 'document'; readonly document: DocumentDto }

export interface JournalEntryDto {
  readonly formatVersion: number
  readonly seq: number
  readonly revision: number
  readonly operationId: string
  readonly committed: boolean
  readonly actor: 'user' | 'agent' | 'system'
  readonly tool?: string
  readonly changedBounds?: readonly Bounds[]
  readonly change?: ChangeDto
}

export interface ManifestDto {
  readonly formatVersion: number
  readonly projectId: string
  readonly documentId: string
  readonly revision: number
  readonly seq: number
  readonly savedAt: number
}

export interface LayerDto {
  readonly id: string
  readonly name: string
  readonly visible: boolean
  readonly opacity: number
  readonly pixels: string
}

export interface DocumentDto {
  readonly formatVersion: number
  readonly id: string
  readonly width: number
  readonly height: number
  readonly revision: number
  readonly activeLayerId: string | null
  readonly layers: readonly LayerDto[]
  readonly palette: Palette
  readonly selection: Selection
  readonly nodes: readonly SemanticNode[]
}

/* ------------------------------------------------------------------ *
 * 像素编解码
 * ------------------------------------------------------------------ */

export function encodePixels(pixels: Uint32Array): string {
  const bytes = Buffer.allocUnsafe(pixels.length * 4)
  for (let i = 0; i < pixels.length; i += 1) {
    const pixel = pixels[i]!
    const offset = i * 4
    bytes[offset] = (pixel >>> 24) & 0xff
    bytes[offset + 1] = (pixel >>> 16) & 0xff
    bytes[offset + 2] = (pixel >>> 8) & 0xff
    bytes[offset + 3] = pixel & 0xff
  }
  return bytes.toString('base64')
}

export function decodePixels(encoded: string, expectedLength?: number): Uint32Array {
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length % 4 !== 0) {
    throw new DomainError('RECOVERY_REQUIRED', '像素数据长度不是 4 的倍数，项目文件已损坏')
  }
  const count = bytes.length / 4
  if (expectedLength !== undefined && count !== expectedLength) {
    throw new DomainError('RECOVERY_REQUIRED', `像素数量不符：期望 ${expectedLength}，实际 ${count}`)
  }
  const pixels = new Uint32Array(count)
  for (let i = 0; i < count; i += 1) {
    const offset = i * 4
    pixels[i] =
      ((bytes[offset]! * 0x1000000 + bytes[offset + 1]! * 0x10000 + bytes[offset + 2]! * 0x100 + bytes[offset + 3]!) >>> 0)
  }
  return pixels
}

/* ------------------------------------------------------------------ *
 * 文档 / 日志 / 清单
 * ------------------------------------------------------------------ */

export function encodeDocument(document: DocumentState): DocumentDto {
  return {
    formatVersion: FORMAT_VERSION,
    id: document.id,
    width: document.width,
    height: document.height,
    revision: document.revision,
    activeLayerId: document.activeLayerId,
    layers: document.layers.map((layer) => ({
      id: layer.id,
      name: layer.name,
      visible: layer.visible,
      opacity: layer.opacity,
      pixels: encodePixels(layer.pixels),
    })),
    palette: {
      id: document.palette.id,
      activeEntryId: document.palette.activeEntryId,
      entries: document.palette.entries.map((entry) => ({ ...entry })),
    },
    selection: { id: document.selection.id, bounds: document.selection.bounds },
    nodes: document.nodes.map((node) => ({ ...node, layerIds: [...node.layerIds] })),
  }
}

function decodeBounds(value: Bounds, width: number, height: number): Bounds {
  const bounds = makeBounds(value.x, value.y, value.width, value.height)
  if (bounds.x + bounds.width > width || bounds.y + bounds.height > height) {
    throw new DomainError('RECOVERY_REQUIRED', '项目文件中的区域超出画布')
  }
  return bounds
}

export function decodeDocument(dto: DocumentDto): DocumentState {
  if (dto.formatVersion !== FORMAT_VERSION) {
    throw new DomainError('RECOVERY_REQUIRED', `不支持的项目格式版本：${dto.formatVersion}`)
  }
  const layers: Layer[] = dto.layers.map((layer) => ({
    id: layer.id,
    name: layer.name,
    visible: layer.visible,
    opacity: layer.opacity,
    pixels: decodePixels(layer.pixels, dto.width * dto.height),
  }))
  if (layers.length === 0) {
    throw new DomainError('RECOVERY_REQUIRED', '项目没有图层')
  }
  const palette: Palette = {
    id: dto.palette.id,
    activeEntryId: dto.palette.activeEntryId,
    entries: dto.palette.entries.map((entry): PaletteEntry => ({ ...entry })),
  }
  const selection: Selection =
    dto.selection.bounds === null
      ? createSelection(dto.selection.id)
      : { id: dto.selection.id, bounds: decodeBounds(dto.selection.bounds, dto.width, dto.height) }
  return {
    id: dto.id,
    width: dto.width,
    height: dto.height,
    revision: dto.revision,
    layers,
    activeLayerId: dto.activeLayerId,
    palette,
    selection,
    nodes: dto.nodes.map((node) => ({ ...node, layerIds: [...node.layerIds] })),
  }
}

export function encodeChange(change: EffectiveChange): ChangeDto {
  if (change.kind === 'document') {
    return { kind: 'document', document: encodeDocument(change.document) }
  }
  return {
    kind: 'pixels',
    regions: change.regions.map((region) => ({
      layerId: region.layerId,
      bounds: region.bounds,
      after: encodePixels(region.after),
    })),
    ...(change.selection === undefined ? {} : { selection: change.selection }),
  }
}

export function encodeJournalEntry(entry: JournalEntry): JournalEntryDto {
  return {
    formatVersion: FORMAT_VERSION,
    seq: entry.seq,
    revision: entry.revision,
    operationId: entry.operationId,
    committed: entry.committed,
    actor: entry.actor,
    ...(entry.tool === undefined ? {} : { tool: entry.tool }),
    ...(entry.changedBounds === undefined ? {} : { changedBounds: entry.changedBounds }),
    ...(entry.change === undefined ? {} : { change: encodeChange(entry.change) }),
  }
}

export interface DecodedJournalEntry {
  readonly seq: number
  readonly revision: number
  readonly operationId: string
  readonly committed: boolean
  readonly actor: 'user' | 'agent' | 'system'
  readonly tool?: string
  readonly changedBounds?: readonly Bounds[]
  readonly change?: {
    readonly kind: 'pixels'
    readonly regions: readonly { layerId: string; bounds: Bounds; after: Uint32Array }[]
    readonly selection?: Selection
  }
  readonly document?: DocumentState
}

export function decodeJournalEntry(dto: JournalEntryDto): DecodedJournalEntry {
  if (dto.formatVersion !== FORMAT_VERSION) {
    throw new DomainError('RECOVERY_REQUIRED', `不支持日志格式版本：${dto.formatVersion}`)
  }
  const base = {
    seq: dto.seq,
    revision: dto.revision,
    operationId: dto.operationId,
    committed: dto.committed,
    actor: dto.actor,
  }
  const withMeta = {
    ...base,
    ...(dto.tool === undefined ? {} : { tool: dto.tool }),
    ...(dto.changedBounds === undefined ? {} : { changedBounds: dto.changedBounds }),
  }
  if (dto.change === undefined) return withMeta
  if (dto.change.kind === 'document') {
    return { ...withMeta, document: decodeDocument(dto.change.document) }
  }
  return {
    ...withMeta,
    change: {
      kind: 'pixels',
      regions: dto.change.regions.map((region) => ({
        layerId: region.layerId,
        bounds: region.bounds,
        after: decodePixels(region.after),
      })),
      ...(dto.change.selection === undefined ? {} : { selection: dto.change.selection }),
    },
  }
}
