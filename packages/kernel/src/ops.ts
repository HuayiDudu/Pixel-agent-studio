import {
  type Bounds,
  type Layer,
  type Pixel,
  type Selection,
  DomainError,
  TRANSPARENT,
  clampBoundsToCanvas,
  intersectBounds,
  isEmptyBounds,
  translateBounds,
  unionBounds,
  withAlpha,
} from '@pas/domain'
import { floodFill } from './fill.ts'
import { type Mask, MaskBuilder } from './mask.ts'
import { type RegionPatch, withRegionPatch } from './patch.ts'
import { type Point, type Raster, copyRegion, fillRegion, getPixel, layerAsRaster } from './raster.ts'
import {
  type DrawMode,
  ellipseMask,
  paintPoints,
  rectMask,
  validateBrushSize,
} from './geometry.ts'

export interface CanvasSize {
  readonly width: number
  readonly height: number
}

export interface EditOutcome {
  /** 逆补丁；null 表示这次操作没有改变任何像素。 */
  readonly patch: RegionPatch | null
  readonly changedBounds: Bounds | null
}



export interface PaintOptions {
  readonly color: Pixel
  readonly size?: number
  readonly selection?: Selection | null
}

export interface ShapeOptions {
  readonly color: Pixel
  readonly mode?: DrawMode
  readonly selection?: Selection | null
}

function writableRegion(canvas: CanvasSize, selection: Selection | null | undefined): Bounds {
  const full: Bounds = { x: 0, y: 0, width: canvas.width, height: canvas.height }
  if (!selection || selection.bounds === null) return full
  return intersectBounds(full, selection.bounds)
}

/**
 * 掩码 → 图层的唯一写入路径。
 *
 * 写入前抓拍逆补丁，写入区域 = 掩码边界 ∩ 可写区域（画布 ∩ 选区），
 * 因此选区裁剪、脏区域和失败还原都在同一处保证。
 */
export function commitMask(
  layer: Layer,
  canvas: CanvasSize,
  mask: Mask,
  paint: Pixel | ((existing: Pixel, x: number, y: number) => Pixel),
  selection?: Selection | null,
): EditOutcome {
  const allowed = writableRegion(canvas, selection)
  const region = intersectBounds(mask.bounds, allowed)
  if (isEmptyBounds(region)) {
    return { patch: null, changedBounds: null }
  }
  const raster = layerAsRaster(layer, canvas.width, canvas.height)
  const edit = withRegionPatch(raster, layer.id, region, () => {
    for (let y = region.y; y < region.y + region.height; y += 1) {
      for (let x = region.x; x < region.x + region.width; x += 1) {
        if (mask.bits[y * mask.width + x] !== 1) continue
        const index = y * raster.width + x
        raster.pixels[index] = typeof paint === 'function' ? paint(raster.pixels[index]!, x, y) : paint
      }
    }
  })
  return { patch: edit.patch, changedBounds: edit.changedBounds }
}

function newMask(canvas: CanvasSize): MaskBuilder {
  return new MaskBuilder(canvas.width, canvas.height)
}

/** 画笔笔画：点序列依次连线后按笔尖尺寸盖章，一次调用=一个原子命令。 */
export function paintStroke(
  layer: Layer,
  canvas: CanvasSize,
  points: readonly Point[],
  options: PaintOptions,
): EditOutcome {
  const builder = newMask(canvas)
  paintPoints(builder, points, options.size ?? 1)
  return commitMask(layer, canvas, builder.build(), options.color, options.selection ?? null)
}

/** 橡皮：把目标像素 alpha 置 0，保留颜色分量（不涂背景色）。 */
export function eraseStroke(
  layer: Layer,
  canvas: CanvasSize,
  points: readonly Point[],
  options: Omit<PaintOptions, 'color'> = {},
): EditOutcome {
  validateBrushSize(options.size ?? 1)
  const builder = newMask(canvas)
  paintPoints(builder, points, options.size ?? 1)
  return commitMask(layer, canvas, builder.build(), (existing) => withAlpha(existing, 0), options.selection ?? null)
}

export function paintLine(
  layer: Layer,
  canvas: CanvasSize,
  from: Point,
  to: Point,
  options: PaintOptions,
): EditOutcome {
  return paintStroke(layer, canvas, [from, to], options)
}

export function paintRect(
  layer: Layer,
  canvas: CanvasSize,
  from: Point,
  to: Point,
  options: ShapeOptions,
): EditOutcome {
  const builder = newMask(canvas)
  rectMask(builder, from, to, options.mode ?? 'stroke')
  return commitMask(layer, canvas, builder.build(), options.color, options.selection ?? null)
}

export function paintEllipse(
  layer: Layer,
  canvas: CanvasSize,
  from: Point,
  to: Point,
  options: ShapeOptions,
): EditOutcome {
  const builder = newMask(canvas)
  ellipseMask(builder, from, to, options.mode ?? 'stroke')
  return commitMask(layer, canvas, builder.build(), options.color, options.selection ?? null)
}

/** 连续区域填充：容差 0，遵守活动选区。 */
export function fillArea(
  layer: Layer,
  canvas: CanvasSize,
  x: number,
  y: number,
  options: PaintOptions,
): EditOutcome {
  const raster = layerAsRaster(layer, canvas.width, canvas.height)
  const clip = options.selection?.bounds ?? null
  const mask = floodFill(raster, x, y, { color: options.color, clip })
  return commitMask(layer, canvas, mask, options.color, options.selection ?? null)
}

/**
 * 移动选区内容：先把选区像素整体复制出来，再清空源区域，最后按偏移写回。
 * 先复制后清空保证 dx/dy 为正负、选区与目标重叠时结果一致。
 */
export function moveSelectionContent(
  layer: Layer,
  canvas: CanvasSize,
  selection: Bounds,
  dx: number,
  dy: number,
): EditOutcome & { readonly selectionBounds: Bounds | null } {
  if (!Number.isInteger(dx) || !Number.isInteger(dy)) {
    throw new DomainError('INVALID_ARGUMENT', `偏移必须是整数，收到 (${String(dx)}, ${String(dy)})`)
  }
  const full: Bounds = { x: 0, y: 0, width: canvas.width, height: canvas.height }
  const source = clampBoundsToCanvas(intersectBounds(selection, full), canvas.width, canvas.height)
  if (isEmptyBounds(source)) {
    throw new DomainError('INVALID_ARGUMENT', '选区为空，无法移动内容')
  }
  if (dx === 0 && dy === 0) {
    return { patch: null, changedBounds: null, selectionBounds: source }
  }
  const destination = translateBounds(source, dx, dy)
  const destinationVisible = clampBoundsToCanvas(destination, canvas.width, canvas.height)
  const region = clampBoundsToCanvas(unionBounds(source, destinationVisible), canvas.width, canvas.height)
  const raster = layerAsRaster(layer, canvas.width, canvas.height)

  const edit = withRegionPatch(raster, layer.id, region, () => {
    const snapshot = copyRegion(raster, source)
    fillRegion(raster, source, TRANSPARENT)
    for (let sy = 0; sy < source.height; sy += 1) {
      for (let sx = 0; sx < source.width; sx += 1) {
        const tx = destination.x + sx
        const ty = destination.y + sy
        if (tx < 0 || ty < 0 || tx >= raster.width || ty >= raster.height) continue
        const value = snapshot[sy * source.width + sx]!
        if (value === TRANSPARENT) continue
        raster.pixels[ty * raster.width + tx] = value
      }
    }
  })
  return {
    patch: edit.patch,
    changedBounds: edit.changedBounds,
    selectionBounds: isEmptyBounds(destinationVisible) ? null : destinationVisible,
  }
}

/**
 * 显式批量换色：把完全等于 from 的像素替换为 to。
 * 只处理可写区域（画布 ∩ 选区），不做容差、不做颜色近似。
 */
export function replaceColor(
  layer: Layer,
  canvas: CanvasSize,
  from: Pixel,
  to: Pixel,
  options: { readonly selection?: Selection | null } = {},
): EditOutcome {
  const raster = layerAsRaster(layer, canvas.width, canvas.height)
  const allowed = writableRegion(canvas, options.selection ?? null)
  if (isEmptyBounds(allowed)) return { patch: null, changedBounds: null }
  const builder = new MaskBuilder(canvas.width, canvas.height)
  for (let y = allowed.y; y < allowed.y + allowed.height; y += 1) {
    for (let x = allowed.x; x < allowed.x + allowed.width; x += 1) {
      if (getPixel(raster, x, y) === from) builder.set(x, y)
    }
  }
  return commitMask(layer, canvas, builder.build(), to, options.selection ?? null)
}

/** 选中区域的像素统计，供无视觉输入时的结构化观察使用。 */
export function regionColorHistogram(
  raster: Raster,
  region: Bounds,
  limit: number = 16,
): Array<{ color: Pixel; count: number }> {
  const clipped = clampBoundsToCanvas(region, raster.width, raster.height)
  if (isEmptyBounds(clipped)) return []
  const counts = new Map<Pixel, number>()
  for (let y = clipped.y; y < clipped.y + clipped.height; y += 1) {
    for (let x = clipped.x; x < clipped.x + clipped.width; x += 1) {
      const value = getPixel(raster, x, y)
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .sort((a, b) => (b[1] - a[1]) || (a[0] - b[0]))
    .slice(0, limit)
    .map(([color, count]) => ({ color, count }))
}
