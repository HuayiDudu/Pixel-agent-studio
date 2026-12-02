import { DomainError } from './errors.ts'

/** 轴对齐矩形，单位是像素，坐标与宽高都是非负整数。 */
export interface Bounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export const EMPTY_BOUNDS: Bounds = { x: 0, y: 0, width: 0, height: 0 }

function assertInteger(value: number, label: string): void {
  if (!Number.isInteger(value)) {
    throw new DomainError('INVALID_ARGUMENT', `${label} 必须是整数，收到 ${String(value)}`)
  }
}

export function bounds(x: number, y: number, width: number, height: number): Bounds {
  assertInteger(x, 'x')
  assertInteger(y, 'y')
  assertInteger(width, 'width')
  assertInteger(height, 'height')
  if (width < 0 || height < 0) {
    throw new DomainError('INVALID_ARGUMENT', `宽高不能为负：${width}×${height}`)
  }
  return { x, y, width, height }
}

export function isEmptyBounds(b: Bounds): boolean {
  return b.width === 0 || b.height === 0
}

/** 由包含端点的两个角生成矩形：width = x1 - x0 + 1。 */
export function boundsFromInclusiveCorners(x0: number, y0: number, x1: number, y1: number): Bounds {
  assertInteger(x0, 'x0')
  assertInteger(y0, 'y0')
  assertInteger(x1, 'x1')
  assertInteger(y1, 'y1')
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    width: Math.abs(x1 - x0) + 1,
    height: Math.abs(y1 - y0) + 1,
  }
}

export function area(b: Bounds): number {
  return b.width * b.height
}

export function boundsEqual(a: Bounds, b: Bounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

export function containsPoint(b: Bounds, x: number, y: number): boolean {
  return x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height
}

export function right(b: Bounds): number {
  return b.x + b.width
}

export function bottom(b: Bounds): number {
  return b.y + b.height
}

/** 求交；任一为空则返回 EMPTY_BOUNDS。 */
export function intersectBounds(a: Bounds, b: Bounds): Bounds {
  const x0 = Math.max(a.x, b.x)
  const y0 = Math.max(a.y, b.y)
  const x1 = Math.min(right(a), right(b))
  const y1 = Math.min(bottom(a), bottom(b))
  if (x1 <= x0 || y1 <= y0) return EMPTY_BOUNDS
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

/** 求并；任一为空时返回另一个。 */
export function unionBounds(a: Bounds, b: Bounds): Bounds {
  if (isEmptyBounds(a)) return b
  if (isEmptyBounds(b)) return a
  const x0 = Math.min(a.x, b.x)
  const y0 = Math.min(a.y, b.y)
  const x1 = Math.max(right(a), right(b))
  const y1 = Math.max(bottom(a), bottom(b))
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

export function unionAllBounds(list: readonly Bounds[]): Bounds {
  return list.reduce<Bounds>((acc, item) => unionBounds(acc, item), EMPTY_BOUNDS)
}

export function translateBounds(b: Bounds, dx: number, dy: number): Bounds {
  assertInteger(dx, 'dx')
  assertInteger(dy, 'dy')
  return { x: b.x + dx, y: b.y + dy, width: b.width, height: b.height }
}

/** 裁剪到画布内（左上角原点，width × height）。 */
export function clampBoundsToCanvas(b: Bounds, canvasWidth: number, canvasHeight: number): Bounds {
  return intersectBounds(b, { x: 0, y: 0, width: canvasWidth, height: canvasHeight })
}

/** 逐像素遍历矩形，顺序固定为行优先，供确定性算法复用。 */
export function forEachPixelInBounds(
  b: Bounds,
  visit: (x: number, y: number) => void,
): void {
  const xEnd = right(b)
  const yEnd = bottom(b)
  for (let y = b.y; y < yEnd; y += 1) {
    for (let x = b.x; x < xEnd; x += 1) {
      visit(x, y)
    }
  }
}
