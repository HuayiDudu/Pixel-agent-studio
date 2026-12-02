import { DomainError, MAX_BRUSH_SIZE, type Bounds, boundsFromInclusiveCorners, isEmptyBounds } from '@pas/domain'
import { type MaskBuilder, maskBoundary } from './mask.ts'
import type { Point } from './raster.ts'

export type DrawMode = 'fill' | 'stroke'

/**
 * 整数 Bresenham 直线，起终点都包含在结果里。
 * 相同输入必须产生相同像素序列（PRD-F-022）。
 */
export function bresenham(from: Point, to: Point): Point[] {
  const points: Point[] = []
  let x = from.x
  let y = from.y
  const dx = Math.abs(to.x - from.x)
  const dy = Math.abs(to.y - from.y)
  const sx = from.x < to.x ? 1 : -1
  const sy = from.y < to.y ? 1 : -1
  let err = dx - dy

  for (;;) {
    points.push({ x, y })
    if (x === to.x && y === to.y) break
    const e2 = 2 * err
    if (e2 > -dy) {
      err -= dy
      x += sx
    }
    if (e2 < dx) {
      err += dx
      y += sy
    }
  }
  return points
}

/** 方形笔尖：size = 1 时就是单像素；偶数尺寸向右下多占一格，保证确定性。 */
export function stampSquare(builder: MaskBuilder, center: Point, size: number): void {
  if (size <= 1) {
    builder.set(center.x, center.y)
    return
  }
  const offset = Math.floor((size - 1) / 2)
  for (let dy = 0; dy < size; dy += 1) {
    for (let dx = 0; dx < size; dx += 1) {
      builder.set(center.x - offset + dx, center.y - offset + dy)
    }
  }
}

export function validateBrushSize(size: number): void {
  if (!Number.isInteger(size) || size < 1 || size > MAX_BRUSH_SIZE) {
    throw new DomainError('INVALID_ARGUMENT', `笔尖尺寸必须是 1—${MAX_BRUSH_SIZE} 的整数，收到 ${String(size)}`)
  }
}

/** 点序列连成一条笔画；每个点按笔尖尺寸盖章。 */
export function paintPoints(builder: MaskBuilder, points: readonly Point[], size: number): void {
  validateBrushSize(size)
  if (points.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '笔画至少需要一个点')
  }
  for (const point of points) {
    assertIntegerPoint(point)
  }
  if (points.length === 1) {
    stampSquare(builder, points[0]!, size)
    return
  }
  for (let i = 1; i < points.length; i += 1) {
    const segment = bresenham(points[i - 1]!, points[i]!)
    for (const point of segment) stampSquare(builder, point, size)
  }
}

export function assertIntegerPoint(point: Point): void {
  if (!Number.isInteger(point.x) || !Number.isInteger(point.y)) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `坐标必须是整数，收到 (${String(point.x)}, ${String(point.y)})`,
    )
  }
}

export function rectMask(
  builder: MaskBuilder,
  from: Point,
  to: Point,
  mode: DrawMode,
): Bounds {
  assertIntegerPoint(from)
  assertIntegerPoint(to)
  const box = boundsFromInclusiveCorners(from.x, from.y, to.x, to.y)
  const x1 = box.x + box.width - 1
  const y1 = box.y + box.height - 1
  for (let y = box.y; y <= y1; y += 1) {
    for (let x = box.x; x <= x1; x += 1) {
      const onEdge = x === box.x || x === x1 || y === box.y || y === y1
      if (mode === 'fill' || onEdge) builder.set(x, y)
    }
  }
  return box
}

/**
 * 中点椭圆算法的整数替代实现：用归一化不等式直接判定每个像素。
 *
 * 判据：((2x + 1 - (x0 + x1 + 1)) · h)² + ((2y + 1 - (y0 + y1 + 1)) · w)² ≤ (w · h)²
 * 全部为整数运算，因此对称、无浮点误差，且宽高为奇数/偶数时都落在同一包围盒内。
 */
export function ellipseMask(
  builder: MaskBuilder,
  from: Point,
  to: Point,
  mode: DrawMode,
): Bounds {
  assertIntegerPoint(from)
  assertIntegerPoint(to)
  if (from.x === to.x && from.y === to.y) {
    builder.set(from.x, from.y)
    return { x: from.x, y: from.y, width: 1, height: 1 }
  }
  const box = boundsFromInclusiveCorners(from.x, from.y, to.x, to.y)
  if (box.width <= 0 || box.height <= 0) {
    throw new DomainError('INVALID_ARGUMENT', '椭圆的宽高必须为正')
  }
  const filled = new Set<number>()
  const cx2 = 2 * box.x + box.width
  const cy2 = 2 * box.y + box.height
  const limit = box.width * box.width * box.height * box.height
  const x1 = box.x + box.width - 1
  const y1 = box.y + box.height - 1
  for (let y = box.y; y <= y1; y += 1) {
    for (let x = box.x; x <= x1; x += 1) {
      const nx = (2 * x + 1 - cx2) * box.height
      const ny = (2 * y + 1 - cy2) * box.width
      if (nx * nx + ny * ny <= limit) filled.add(y * builder.width + x)
    }
  }
  if (mode === 'fill') {
    for (const index of filled) {
      builder.set(index % builder.width, Math.floor(index / builder.width))
    }
    return box
  }
  for (const index of filled) {
    const x = index % builder.width
    const y = Math.floor(index / builder.width)
    const west = filled.has(y * builder.width + (x - 1))
    const east = filled.has(y * builder.width + (x + 1))
    const north = filled.has((y - 1) * builder.width + x)
    const south = filled.has((y + 1) * builder.width + x)
    if (!west || !east || !north || !south) builder.set(x, y)
  }
  return box
}

/** 掩码外边界；供需要描边语义的调用方复用。 */
export function boundaryOf(builder: MaskBuilder): MaskBuilder {
  return maskBoundary(builder.build())
}

export function isEmptyBox(box: Bounds): boolean {
  return isEmptyBounds(box)
}
