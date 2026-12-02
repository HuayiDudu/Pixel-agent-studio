import {
  DomainError,
  MAX_LAYERS,
  MAX_NAME_LENGTH,
  MAX_PALETTE_ENTRIES,
  activeLayer,
  createLayer,
  findLayer,
  withName,
  withOpacity,
  withVisibility,
  type DocumentState,
  type Layer,
  type Palette,
  type PaletteEntry,
  type SemanticNode,
} from '@pas/domain'
import { resolveColor } from '../colors.ts'
import type {
  ManageLayersPayload,
  ManagePalettePayload,
  ManageSemanticNodesPayload,
} from '../payloads.ts'
import { assertBoundsInCanvas, structureExecution } from './shared.ts'
import { defineCommand } from './types.ts'

/**
 * 结构管理命令（图层 / 调色板 / 语义节点）。
 *
 * 三个共同点：
 * 1. 只改结构与属性，像素缓冲不复制、不重写；
 * 2. 全部走 `structureExecution`，撤销时只恢复结构（见 history.ts 的说明）；
 * 3. 容量与名称长度在这里判（LIMIT_EXCEEDED / INVALID_ARGUMENT），协议层不写 max()。
 */

function requireString(value: string | undefined, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DomainError('INVALID_ARGUMENT', `缺少必填参数 ${field}`)
  }
  const trimmed = value.trim()
  if (trimmed.length > MAX_NAME_LENGTH) {
    throw new DomainError('LIMIT_EXCEEDED', `${field} 超过 ${MAX_NAME_LENGTH} 个字符`, {
      max: MAX_NAME_LENGTH,
      actual: trimmed.length,
    })
  }
  return trimmed
}

function insertLayer(layers: readonly Layer[], layer: Layer, afterLayerId: string | null | undefined): Layer[] {
  const next = [...layers]
  if (afterLayerId === null) {
    next.unshift(layer)
    return next
  }
  if (afterLayerId === undefined) {
    next.push(layer)
    return next
  }
  const index = next.findIndex((item) => item.id === afterLayerId)
  if (index < 0) {
    throw new DomainError('INVALID_ARGUMENT', `afterLayerId 不存在：${afterLayerId}`)
  }
  next.splice(index + 1, 0, layer)
  return next
}

function reorderLayer(layers: readonly Layer[], layerId: string, afterLayerId: string | null | undefined): Layer[] {
  const current = layers.find((item) => item.id === layerId)
  if (!current) throw new DomainError('INVALID_ARGUMENT', `图层不存在：${layerId}`)
  if (afterLayerId === layerId) return [...layers]
  const rest = layers.filter((item) => item.id !== layerId)
  if (afterLayerId === null) return [current, ...rest]
  if (afterLayerId === undefined) return [...rest, current]
  const index = rest.findIndex((item) => item.id === afterLayerId)
  if (index < 0) throw new DomainError('INVALID_ARGUMENT', `afterLayerId 不存在：${afterLayerId}`)
  const next = [...rest]
  next.splice(index + 1, 0, current)
  return next
}

export const manageLayersCommand = defineCommand<ManageLayersPayload>('manage_layers', (context, payload) => {
  const document = context.document
  const layers = document.layers

  switch (payload.action) {
    case 'add': {
      if (layers.length >= MAX_LAYERS) {
        throw new DomainError('LIMIT_EXCEEDED', `图层数超过上限 ${MAX_LAYERS}`, { max: MAX_LAYERS })
      }
      const name = payload.name === undefined ? undefined : requireString(payload.name, 'name')
      const layer = createLayer({
        id: context.ids.next('layer'),
        width: document.width,
        height: document.height,
        name: name ?? `Layer ${layers.length}`,
      })
      const nextLayers = insertLayer(layers, layer, payload.afterLayerId)
      return structureExecution(document, {
        ...document,
        layers: nextLayers,
        activeLayerId: layer.id,
      })
    }
    case 'remove': {
      const layerId = requireString(payload.layerId, 'layerId')
      const index = layers.findIndex((item) => item.id === layerId)
      if (index < 0) throw new DomainError('INVALID_ARGUMENT', `图层不存在：${layerId}`)
      const nextLayers = layers.filter((item) => item.id !== layerId)
      const nextActive =
        document.activeLayerId === layerId
          ? (nextLayers[Math.min(index, nextLayers.length - 1)]?.id ?? null)
          : document.activeLayerId
      return structureExecution(document, { ...document, layers: nextLayers, activeLayerId: nextActive })
    }
    case 'rename': {
      const layerId = requireString(payload.layerId, 'layerId')
      const name = requireString(payload.name, 'name')
      const layer = requireLayerOrThrow(document, layerId)
      return structureExecution(document, {
        ...document,
        layers: layers.map((item) => (item.id === layer.id ? withName(item, name) : item)),
      })
    }
    case 'reorder': {
      const layerId = requireString(payload.layerId, 'layerId')
      return structureExecution(document, {
        ...document,
        layers: reorderLayer(layers, layerId, payload.afterLayerId),
      })
    }
    case 'set-visible': {
      const layerId = requireString(payload.layerId, 'layerId')
      if (typeof payload.visible !== 'boolean') {
        throw new DomainError('INVALID_ARGUMENT', 'set-visible 需要布尔参数 visible')
      }
      const layer = requireLayerOrThrow(document, layerId)
      return structureExecution(document, {
        ...document,
        layers: layers.map((item) => (item.id === layer.id ? withVisibility(item, payload.visible!) : item)),
      })
    }
    case 'set-opacity': {
      const layerId = requireString(payload.layerId, 'layerId')
      if (!Number.isInteger(payload.opacity) || payload.opacity! < 0 || payload.opacity! > 255) {
        throw new DomainError('INVALID_ARGUMENT', 'opacity 必须是 0—255 的整数')
      }
      const layer = requireLayerOrThrow(document, layerId)
      return structureExecution(document, {
        ...document,
        layers: layers.map((item) => (item.id === layer.id ? withOpacity(item, payload.opacity!) : item)),
      })
    }
    case 'set-active': {
      const layerId = requireString(payload.layerId, 'layerId')
      requireLayerOrThrow(document, layerId)
      if (document.activeLayerId === layerId) return structureExecution(document, document)
      return structureExecution(document, { ...document, activeLayerId: layerId })
    }
    default:
      throw new DomainError('INVALID_ARGUMENT', `未知的图层操作：${String(payload.action)}`)
  }
})

function requireLayerOrThrow(document: DocumentState, layerId: string): Layer {
  const layer = findLayer(document, layerId)
  if (!layer) throw new DomainError('INVALID_ARGUMENT', `图层不存在：${layerId}`)
  return layer
}

function buildPalette(
  document: DocumentState,
  mutate: (palette: Palette) => Palette,
): DocumentState {
  const next = mutate(document.palette)
  if (next.entries.length > MAX_PALETTE_ENTRIES) {
    throw new DomainError('LIMIT_EXCEEDED', `调色板条目超过上限 ${MAX_PALETTE_ENTRIES}`, {
      max: MAX_PALETTE_ENTRIES,
    })
  }
  return { ...document, palette: next }
}

function requireEntryId(payload: ManagePalettePayload): string {
  return requireString(payload.entryId, 'entryId')
}

export const managePaletteCommand = defineCommand<ManagePalettePayload>('manage_palette', (context, payload) => {
  const document = context.document
  const palette = document.palette

  switch (payload.action) {
    case 'add': {
      if (palette.entries.length >= MAX_PALETTE_ENTRIES) {
        throw new DomainError('LIMIT_EXCEEDED', `调色板条目超过上限 ${MAX_PALETTE_ENTRIES}`, {
          max: MAX_PALETTE_ENTRIES,
        })
      }
      const color = resolveColor(payload.color)
      const id = context.ids.next('color')
      const name = payload.name === undefined ? id : requireString(payload.name, 'name')
      const entry: PaletteEntry = { id, name, color }
      return structureExecution(
        document,
        buildPalette(document, (current) => ({
          ...current,
          entries: [...current.entries, entry],
          activeEntryId: current.activeEntryId ?? entry.id,
        })),
      )
    }
    case 'remove': {
      const entryId = requireEntryId(payload)
      if (!palette.entries.some((entry) => entry.id === entryId)) {
        throw new DomainError('INVALID_ARGUMENT', `调色板条目不存在：${entryId}`)
      }
      const entries = palette.entries.filter((entry) => entry.id !== entryId)
      const activeEntryId =
        palette.activeEntryId === entryId ? (entries[0]?.id ?? null) : palette.activeEntryId
      return structureExecution(document, buildPalette(document, (current) => ({ ...current, entries, activeEntryId })))
    }
    case 'update': {
      const entryId = requireEntryId(payload)
      const existing = palette.entries.find((entry) => entry.id === entryId)
      if (!existing) throw new DomainError('INVALID_ARGUMENT', `调色板条目不存在：${entryId}`)
      const color = payload.color === undefined ? existing.color : resolveColor(payload.color)
      const name = payload.name === undefined ? existing.name : requireString(payload.name, 'name')
      return structureExecution(
        document,
        buildPalette(document, (current) => ({
          ...current,
          entries: current.entries.map((entry) =>
            entry.id === entryId ? { ...entry, color, name } : entry,
          ),
        })),
      )
    }
    case 'select': {
      const entryId = requireEntryId(payload)
      if (!palette.entries.some((entry) => entry.id === entryId)) {
        throw new DomainError('INVALID_ARGUMENT', `调色板条目不存在：${entryId}`)
      }
      return structureExecution(
        document,
        buildPalette(document, (current) => ({ ...current, activeEntryId: entryId })),
      )
    }
    default:
      throw new DomainError('INVALID_ARGUMENT', `未知的调色板操作：${String(payload.action)}`)
  }
})

export const manageSemanticNodesCommand = defineCommand<ManageSemanticNodesPayload>(
  'manage_semantic_nodes',
  (context, payload) => {
    const document = context.document

    switch (payload.action) {
      case 'create': {
        const name = requireString(payload.name, 'name')
        if (!payload.bounds) throw new DomainError('INVALID_ARGUMENT', 'create 需要 bounds')
        assertBoundsInCanvas(document, payload.bounds, 'bounds')
        const layerIds = payload.layerIds ?? []
        for (const layerId of layerIds) requireLayerOrThrow(document, layerId)
        const node: SemanticNode = {
          id: context.ids.next('node'),
          kind: payload.kind ?? 'named-object',
          name,
          bounds: payload.bounds,
          layerIds,
          source: { actor: context.actor.kind, operationId: context.operationId },
        }
        return structureExecution(document, { ...document, nodes: [...document.nodes, node] })
      }
      case 'rename': {
        const nodeId = requireString(payload.nodeId, 'nodeId')
        const name = requireString(payload.name, 'name')
        const existing = document.nodes.find((node) => node.id === nodeId)
        if (!existing) throw new DomainError('INVALID_ARGUMENT', `语义节点不存在：${nodeId}`)
        return structureExecution(document, {
          ...document,
          nodes: document.nodes.map((node) => (node.id === nodeId ? { ...node, name } : node)),
        })
      }
      case 'delete': {
        const nodeId = requireString(payload.nodeId, 'nodeId')
        if (!document.nodes.some((node) => node.id === nodeId)) {
          throw new DomainError('INVALID_ARGUMENT', `语义节点不存在：${nodeId}`)
        }
        // 删除节点不级联删除像素（开发文档 4.2）。
        return structureExecution(document, {
          ...document,
          nodes: document.nodes.filter((node) => node.id !== nodeId),
        })
      }
      default:
        throw new DomainError('INVALID_ARGUMENT', `未知的语义节点操作：${String(payload.action)}`)
    }
  },
)

/** 供外部（如 save/close）引用的当前活动图层，避免各处重复实现。 */
export function currentLayer(document: DocumentState): Layer | undefined {
  return activeLayer(document)
}
