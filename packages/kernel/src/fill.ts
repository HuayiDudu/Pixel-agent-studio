import {
  type Bounds,
  type Pixel,
  DomainError,
  EMPTY_BOUNDS,
  clampBoundsToCanvas,
  containsPoint,
  isEmptyBounds,
} from '@pas/domain'
import { type Mask, MaskBuilder } from './mask.ts'
import { type Raster, getPixel } from './raster.ts'

export interface FillOptions {
  readonly color: Pixel
  /** 活动选区；null 表示全画布可写。 */
  readonly clip: Bounds | null
}

/**
 * 连续区域填充：行优先扫描线算法，颜色容差固定为 0（PRD-F-023）。
 *
 * 不直接写图层，而是产出“要填充哪些像素”的掩码，写入由统一路径完成，
 * 这样逆补丁/脏区域与其它几何操作共享同一套原子性保证。
 */
export function floodFill(
  raster: Raster,
  startX: number,
  startY: number,
  options: FillOptions,
): Mask {
  const builder = new MaskBuilder(raster.width, raster.height)
  const clip: Bounds = options.clip ?? { x: 0, y: 0, width: raster.width, height: raster.height }
  const limit = clampBoundsToCanvas(clip, raster.width, raster.height)
  if (isEmptyBounds(limit) || !containsPoint(limit, startX, startY)) {
    return builder.build()
  }
  if (!Number.isInteger(startX) || !Number.isInteger(startY)) {
    throw new DomainError('INVALID_ARGUMENT', `填充起点必须是整数，收到 (${String(startX)}, ${String(startY)})`)
  }
  const target = getPixel(raster, startX, startY)
  if (target === options.color) {
    // 已经是目标颜色：不产生版本（开发文档 9 的“已访问相同颜色”情形）。
    return builder.build()
  }

  const width = raster.width
  const limitRight = limit.x + limit.width
  const limitBottom = limit.y + limit.height
  const queued = new Uint8Array(width * raster.height)
  const stack: number[] = [startY * width + startX]
  queued[startY * width + startX] = 1

  while (stack.length > 0) {
    const seed = stack.pop()!
    const seedY = Math.floor(seed / width)
    const seedX = seed - seedY * width
    if (builder.has(seedX, seedY)) continue
    if (getPixel(raster, seedX, seedY) !== target) continue

    let left = seedX
    while (left - 1 >= limit.x && !builder.has(left - 1, seedY) && getPixel(raster, left - 1, seedY) === target) {
      left -= 1
    }
    let right = seedX
    while (
      right + 1 < limitRight &&
      !builder.has(right + 1, seedY) &&
      getPixel(raster, right + 1, seedY) === target
    ) {
      right += 1
    }

    for (let x = left; x <= right; x += 1) {
      builder.set(x, seedY)
      if (seedY - 1 >= limit.y) {
        const upIndex = (seedY - 1) * width + x
        if (queued[upIndex] === 0 && getPixel(raster, x, seedY - 1) === target) {
          queued[upIndex] = 1
          stack.push(upIndex)
        }
      }
      if (seedY + 1 < limitBottom) {
        const downIndex = (seedY + 1) * width + x
        if (queued[downIndex] === 0 && getPixel(raster, x, seedY + 1) === target) {
          queued[downIndex] = 1
          stack.push(downIndex)
        }
      }
    }
  }
  return builder.build()
}

export { EMPTY_BOUNDS }
