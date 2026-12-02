import {
  TRANSPARENT,
  alphaOf,
  clampBoundsToCanvas,
  isEmptyBounds,
  toHexColor,
  type Bounds,
} from '@pas/domain'

/**
 * 区域统计：无视觉输入时的"结构化降级"依据（PRD-F-015 / AC-03）。
 * 只给像素事实（数量、非空范围、颜色分布），不给任何"看起来像什么"的推断。
 */
export interface RegionStats {
  readonly pixels: number
  readonly nonEmptyPixels: number
  readonly nonEmptyBounds: Bounds | null
  readonly colors: readonly { readonly color: string; readonly count: number }[]
}

export function colorStats(pixels: Uint32Array, width: number, bounds: Bounds, limit = 8): RegionStats {
  const canvasHeight = Math.floor(pixels.length / width)
  const clipped = clampBoundsToCanvas(bounds, width, canvasHeight)
  if (isEmptyBounds(clipped)) {
    return { pixels: 0, nonEmptyPixels: 0, nonEmptyBounds: null, colors: [] }
  }
  const counts = new Map<number, number>()
  let nonEmpty = 0
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (let y = clipped.y; y < clipped.y + clipped.height; y += 1) {
    for (let x = clipped.x; x < clipped.x + clipped.width; x += 1) {
      const value = pixels[y * width + x] ?? TRANSPARENT
      counts.set(value, (counts.get(value) ?? 0) + 1)
      if (alphaOf(value) === 0) continue
      nonEmpty += 1
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }

  const colors = [...counts.entries()]
    .sort((a, b) => (b[1] - a[1]) || (a[0] - b[0]))
    .slice(0, limit)
    .map(([color, count]) => ({ color: toHexColor(color), count }))

  return {
    pixels: clipped.width * clipped.height,
    nonEmptyPixels: nonEmpty,
    nonEmptyBounds:
      maxX < minX || maxY < minY
        ? null
        : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
    colors,
  }
}
