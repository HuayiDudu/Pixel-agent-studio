import {
  DomainError,
  type Bounds,
  type DocumentState,
  type Layer,
} from '@pas/domain'
import { copyRegion, layerAsRaster, pasteRegion } from '@pas/kernel'
import { applyStructure, type HistoryEntry, type RegionChange } from '../history.ts'
import type { EffectiveChange } from '../changes.ts'
import type { UndoRedoPayload } from '../payloads.ts'
import { canvasOf } from './shared.ts'
import { defineCommand, type CommandContext, type CommandExecution } from './types.ts'

/**
 * 撤销 / 重做（M2：按命令撤销）。
 *
 * 语义：
 * - 撤销产生**新版本**，历史只追加（被撤销的记录标记 undone，不删除）；
 * - 像素命令按区域逆补丁还原；结构命令只恢复结构与属性（像素由各自的命令负责）；
 * - 计划步骤级撤销需要计划与命令的关联表，留到 M2.5（此处显式拒绝，不静默降级）。
 */

function resolveTarget(context: CommandContext, payload: UndoRedoPayload, mode: 'undo' | 'redo'): HistoryEntry {
  const target = payload.target
  if ('stepId' in target) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `${mode} 暂不支持按计划步骤定位；M2 请使用 target.operationId`,
    )
  }
  const operationId = target.operationId
  const entry =
    mode === 'undo'
      ? context.session.history.findUndoable(operationId)
      : context.session.history.findRedoable(operationId)
  if (!entry) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      mode === 'undo'
        ? `没有可撤销的命令：${operationId}`
        : `没有可重做的命令：${operationId}`,
    )
  }
  return entry
}

function findLayerOrThrow(document: DocumentState, layerId: string): Layer {
  const layer = document.layers.find((item) => item.id === layerId)
  if (!layer) {
    throw new DomainError('INVALID_ARGUMENT', `目标图层已不存在，无法还原像素：${layerId}`)
  }
  return layer
}

function applyPixelInverse(
  context: CommandContext,
  entry: HistoryEntry,
  direction: 'before' | 'after',
): CommandExecution {
  const document = context.document
  const canvas = canvasOf(document)
  const change = entry.change
  if (change.kind !== 'pixels') throw new Error('applyPixelInverse 只接受像素变更')

  const writes: { layerId: string; bounds: Bounds; after: Uint32Array }[] = []
  const historyRegions: RegionChange[] = []
  const changedBounds: Bounds[] = []

  for (const region of change.regions) {
    const layer = findLayerOrThrow(document, region.layerId)
    const raster = layerAsRaster(layer, canvas.width, canvas.height)
    const current = copyRegion(raster, region.bounds)
    const target = direction === 'before' ? region.before : region.after
    pasteRegion(raster, region.bounds, target)
    writes.push({ layerId: region.layerId, bounds: region.bounds, after: target })
    historyRegions.push({ layerId: region.layerId, bounds: region.bounds, before: current, after: target })
    changedBounds.push(region.bounds)
  }

  const selection =
    direction === 'before' ? change.selectionBefore : change.selectionAfter
  const nextDocument: DocumentState | undefined =
    selection === undefined ? undefined : { ...document, selection }
  const effect: EffectiveChange = {
    kind: 'pixels',
    regions: writes,
    ...(selection === undefined ? {} : { selection }),
  }

  return {
    committed: true,
    changedBounds,
    // 撤销本身不追加历史条目：目标记录只切换 undone 标记，重做才有明确对象。
    history: null,
    ...(nextDocument === undefined ? {} : { document: nextDocument }),
    effect,
  }
}

function applyStructureInverse(context: CommandContext, entry: HistoryEntry, direction: 'before' | 'after'): CommandExecution {
  const change = entry.change
  if (change.kind !== 'structure') throw new Error('applyStructureInverse 只接受结构变更')
  const snapshot = direction === 'before' ? change.before : change.after
  const nextDocument = applyStructure(context.document, snapshot)
  return {
    committed: true,
    changedBounds: [],
    history: null,
    document: nextDocument,
    effect: { kind: 'document', document: nextDocument },
  }
}

function invert(context: CommandContext, payload: UndoRedoPayload, direction: 'before' | 'after'): CommandExecution {
  const entry = resolveTarget(context, payload, direction === 'before' ? 'undo' : 'redo')
  const execution =
    entry.change.kind === 'pixels'
      ? applyPixelInverse(context, entry, direction)
      : applyStructureInverse(context, entry, direction)
  if (direction === 'before') context.session.history.markUndone(entry)
  else context.session.history.markRedone(entry)
  return execution
}

export const undoCommand = defineCommand<UndoRedoPayload>('undo', (context, payload) =>
  invert(context, payload, 'before'),
)

export const redoCommand = defineCommand<UndoRedoPayload>('redo', (context, payload) =>
  invert(context, payload, 'after'),
)

export const HISTORY_COMMANDS = [undoCommand, redoCommand] as const
