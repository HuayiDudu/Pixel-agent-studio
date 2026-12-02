import {
  DomainError,
  MAX_BRUSH_SIZE,
  MAX_POINTS_PER_COMMAND,
  clearSelection,
  selectBounds,
  type Selection,
} from '@pas/domain'
import {
  copyRegion,
  eraseStroke,
  fillArea,
  layerAsRaster,
  moveSelectionContent,
  paintEllipse,
  paintLine,
  paintRect,
  paintStroke,
  replaceColor,
  type EditOutcome,
} from '@pas/kernel'
import { resolveColor } from '../colors.ts'
import type {
  DrawPayload,
  FillRegionPayload,
  MoveSelectionPayload,
  ReplaceColorsPayload,
  SetSelectionPayload,
} from '../payloads.ts'
import {
  assertBoundsInCanvas,
  canvasOf,
  NO_CHANGE,
  pixelExecution,
  requireLayer,
  structureExecution,
} from './shared.ts'
import { defineCommand } from './types.ts'

/** 业务容量检查：数值上限只在应用层判（协议层不写 max()，见 R2）。 */
function checkBrushSize(size: number | undefined): number {
  const value = size ?? 1
  if (!Number.isInteger(value) || value < 1) {
    throw new DomainError('INVALID_ARGUMENT', `size 必须是 1 以上的整数，收到 ${String(size)}`)
  }
  if (value > MAX_BRUSH_SIZE) {
    throw new DomainError('LIMIT_EXCEEDED', `size 超过上限 ${MAX_BRUSH_SIZE}`, {
      max: MAX_BRUSH_SIZE,
      requested: value,
    })
  }
  return value
}

export const drawCommand = defineCommand<DrawPayload>('draw', (context, payload) => {
  const document = context.document
  const layer = requireLayer(document, payload.layerId)
  const canvas = canvasOf(document)

  if (!Array.isArray(payload.points) || payload.points.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', 'points 至少需要一个点')
  }
  if (payload.points.length > MAX_POINTS_PER_COMMAND) {
    throw new DomainError('LIMIT_EXCEEDED', `points 超过上限 ${MAX_POINTS_PER_COMMAND}`, {
      max: MAX_POINTS_PER_COMMAND,
      requested: payload.points.length,
    })
  }
  const size = checkBrushSize(payload.size)
  const selection = document.selection
  const first = payload.points[0]!
  const last = payload.points[payload.points.length - 1]!

  let outcome: EditOutcome
  switch (payload.tool) {
    case 'eraser':
      outcome = eraseStroke(layer, canvas, payload.points, { size, selection })
      break
    case 'brush':
      outcome = paintStroke(layer, canvas, payload.points, { color: resolveColor(payload.color), size, selection })
      break
    case 'line':
      outcome = paintLine(layer, canvas, first, last, {
        color: resolveColor(payload.color),
        size,
        selection,
      })
      break
    case 'rect':
    case 'ellipse': {
      const options = {
        color: resolveColor(payload.color),
        mode: payload.mode ?? 'stroke',
        selection,
      } as const
      outcome =
        payload.tool === 'rect'
          ? paintRect(layer, canvas, first, last, options)
          : paintEllipse(layer, canvas, first, last, options)
      break
    }
    default:
      throw new DomainError('INVALID_ARGUMENT', `未知的绘制工具：${String(payload.tool)}`)
  }
  return pixelExecution(layer, canvas, outcome)
})

export const fillRegionCommand = defineCommand<FillRegionPayload>('fill_region', (context, payload) => {
  const document = context.document
  const layer = requireLayer(document, payload.layerId)
  const canvas = canvasOf(document)
  if (!Number.isInteger(payload.x) || !Number.isInteger(payload.y)) {
    throw new DomainError('INVALID_ARGUMENT', 'x / y 必须是整数坐标')
  }
  const outcome = fillArea(layer, canvas, payload.x, payload.y, {
    color: resolveColor(payload.color),
    selection: document.selection,
  })
  return pixelExecution(layer, canvas, outcome)
})

/** 选区命令：只改结构，不碰像素。 */
export const setSelectionCommand = defineCommand<SetSelectionPayload>('set_selection', (context, payload) => {
  const document = context.document
  const bounds = payload.bounds ?? null
  if (bounds !== null) assertBoundsInCanvas(document, bounds)
  const nextSelection: Selection =
    bounds === null ? clearSelection(document.selection) : selectBounds(document.selection.id, bounds)
  if (nextSelection.bounds === null && document.selection.bounds === null) return NO_CHANGE
  return structureExecution(document, { ...document, selection: nextSelection })
})

export const moveSelectionCommand = defineCommand<MoveSelectionPayload>('move_selection', (context, payload) => {
  const document = context.document
  const layer = requireLayer(document, payload.layerId)
  const canvas = canvasOf(document)
  if (!Number.isInteger(payload.dx) || !Number.isInteger(payload.dy)) {
    throw new DomainError('INVALID_ARGUMENT', 'dx / dy 必须是整数')
  }
  if (document.selection.bounds === null) {
    throw new DomainError('INVALID_ARGUMENT', '当前没有活动选区，无法移动内容')
  }
  const outcome = moveSelectionContent(layer, canvas, document.selection.bounds, payload.dx, payload.dy)
  const nextSelection: Selection =
    outcome.selectionBounds === null
      ? clearSelection(document.selection)
      : selectBounds(document.selection.id, outcome.selectionBounds)
  const execution = pixelExecution(layer, canvas, outcome, {
    selectionBefore: document.selection,
    selectionAfter: nextSelection,
  })
  if (!execution.committed) return execution
  return { ...execution, document: { ...document, selection: nextSelection } }
})

/** 显式批量换色：只替换完全等于 from 的像素；不会从调色板推断意图。 */
export const replaceColorsCommand = defineCommand<ReplaceColorsPayload>(
  'replace_colors',
  (context, payload) => {
    const document = context.document
    const from = resolveColor(payload.from, 'from')
    const to = resolveColor(payload.to, 'to')
    const canvas = canvasOf(document)
    const targets =
      payload.layerIds === undefined
        ? document.layers
        : payload.layerIds.map((layerId) => requireLayer(document, layerId))
    const selection = payload.selectionOnly === true ? document.selection : null

    const regions: {
      layerId: string
      bounds: NonNullable<EditOutcome['changedBounds']>
      before: Uint32Array
      after: Uint32Array
    }[] = []
    for (const layer of targets) {
      const outcome = replaceColor(layer, canvas, from, to, { selection })
      if (!outcome.patch || !outcome.changedBounds) continue
      const raster = layerAsRaster(layer, canvas.width, canvas.height)
      regions.push({
        layerId: layer.id,
        bounds: outcome.changedBounds,
        before: outcome.patch.before,
        after: copyRegion(raster, outcome.changedBounds),
      })
    }
    if (regions.length === 0) return NO_CHANGE
    return {
      committed: true,
      changedBounds: regions.map((region) => region.bounds),
      history: { kind: 'pixels', regions },
      effect: {
        kind: 'pixels',
        regions: regions.map((region) => ({
          layerId: region.layerId,
          bounds: region.bounds,
          after: region.after,
        })),
      },
    }
  },
)

export const PAINT_COMMANDS = [
  drawCommand,
  fillRegionCommand,
  setSelectionCommand,
  moveSelectionCommand,
  replaceColorsCommand,
] as const
