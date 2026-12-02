import {
  DomainError,
  activeLayer,
  findLayer,
  type Bounds,
  type DocumentState,
  type Layer,
  type Selection,
} from '@pas/domain'
import {
  copyRegion,
  layerAsRaster,
  type CanvasSize,
  type EditOutcome,
} from '@pas/kernel'
import type { HistoryChange } from '../history.ts'
import { structureSnapshot } from '../history.ts'
import type { CommandExecution } from './types.ts'

/**
 * 命令处理器的公共构件：图层解析、变更包装、结构提交包装。
 *
 * 放在一处是为了让"一次提交要报告什么"只有一种写法，
 * 不同命令族（paint/structure/undo）不会各自拼出语义不同的结果。
 */

export const NO_CHANGE: CommandExecution = {
  committed: false,
  changedBounds: [],
  history: null,
  effect: null,
}

export function canvasOf(document: DocumentState): CanvasSize {
  return { width: document.width, height: document.height }
}

/** 解析目标图层：显式 layerId 优先，否则活动图层。 */
export function requireLayer(document: DocumentState, layerId?: string): Layer {
  if (layerId !== undefined) {
    const layer = findLayer(document, layerId)
    if (!layer) {
      throw new DomainError('INVALID_ARGUMENT', `图层不存在：${layerId}`)
    }
    return layer
  }
  const layer = activeLayer(document)
  if (!layer) {
    throw new DomainError('INVALID_ARGUMENT', '文档没有活动图层，请先创建或选择图层')
  }
  return layer
}

export function assertBoundsInCanvas(document: DocumentState, bounds: Bounds, field = 'bounds'): void {
  if (!Number.isInteger(bounds.x) || !Number.isInteger(bounds.y)) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 坐标必须是整数`)
  }
  if (!Number.isInteger(bounds.width) || !Number.isInteger(bounds.height)) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 宽高必须是整数`)
  }
  if (bounds.width <= 0 || bounds.height <= 0) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 宽高必须为正`)
  }
  if (bounds.x < 0 || bounds.y < 0 || bounds.x + bounds.width > document.width || bounds.y + bounds.height > document.height) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 超出画布范围`)
  }
}

/** 像素命令的统一结果：抓取写后区域，生成撤销信息与日志重放信息。 */
export function pixelExecution(
  layer: Layer,
  canvas: CanvasSize,
  outcome: EditOutcome,
  options: { readonly selectionBefore?: Selection; readonly selectionAfter?: Selection } = {},
): CommandExecution {
  if (!outcome.patch || !outcome.changedBounds) return NO_CHANGE
  const raster = layerAsRaster(layer, canvas.width, canvas.height)
  const after = copyRegion(raster, outcome.patch.bounds)
  const history: HistoryChange = {
    kind: 'pixels',
    regions: [
      { layerId: layer.id, bounds: outcome.patch.bounds, before: outcome.patch.before, after },
    ],
    ...(options.selectionBefore === undefined ? {} : { selectionBefore: options.selectionBefore }),
    ...(options.selectionAfter === undefined ? {} : { selectionAfter: options.selectionAfter }),
  }
  return {
    committed: true,
    changedBounds: [outcome.changedBounds],
    history,
    effect: {
      kind: 'pixels',
      regions: [{ layerId: layer.id, bounds: outcome.patch.bounds, after }],
      ...(options.selectionAfter === undefined ? {} : { selection: options.selectionAfter }),
    },
  }
}

/** 结构命令的统一结果：只记录结构与属性（共享像素缓冲）。 */
export function structureExecution(
  before: DocumentState,
  after: DocumentState,
  changedBounds: readonly Bounds[] = [],
): CommandExecution {
  return {
    committed: true,
    changedBounds,
    history: { kind: 'structure', before: structureSnapshot(before), after: structureSnapshot(after) },
    document: after,
    effect: { kind: 'document', document: after },
  }
}

/** 无像素变化但需要落结构（例如选区被规范化为 null）。 */
export function documentOnly(document: DocumentState): CommandExecution {
  return {
    committed: true,
    changedBounds: [],
    history: null,
    document,
    effect: { kind: 'document', document },
  }
}
