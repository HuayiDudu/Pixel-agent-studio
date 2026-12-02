import {
  type Layer,
  type Pixel,
  TRANSPARENT,
  alphaOf,
  blueOf,
  greenOf,
  mul255,
  redOf,
  withAlpha,
} from '@pas/domain'

/**
 * 单个像素的 source-over 合成，全部为整数运算。
 *
 * 公式（开发文档 9「合成」）：
 *   sa  = round(srcA · opacity / 255)
 *   w   = round(dstA · (255 − sa) / 255)
 *   outA = sa + w
 *   outC = round((srcC · sa + dstC · w) / outA)
 *
 * 结果与平台无关，Node、浏览器和 PNG 导出必须逐位一致（AC-16）。
 */
export function blendPixelOver(destination: Pixel, source: Pixel, opacity: number = 255): Pixel {
  const sourceAlpha = mul255(alphaOf(source), opacity)
  if (sourceAlpha === 0) return destination
  if (sourceAlpha === 255) return withAlpha(source, 255)
  const destinationAlpha = alphaOf(destination)
  const weight = mul255(destinationAlpha, 255 - sourceAlpha)
  const outAlpha = sourceAlpha + weight
  if (outAlpha === 0) return TRANSPARENT
  const half = outAlpha >> 1
  const r = Math.floor((redOf(source) * sourceAlpha + redOf(destination) * weight + half) / outAlpha)
  const g = Math.floor((greenOf(source) * sourceAlpha + greenOf(destination) * weight + half) / outAlpha)
  const b = Math.floor((blueOf(source) * sourceAlpha + blueOf(destination) * weight + half) / outAlpha)
  return ((r * 0x1000000 + g * 0x10000 + b * 0x100 + outAlpha) >>> 0) as Pixel
}

/**
 * 从底到顶合成可见图层。不可变：返回新的像素缓冲。
 * 隐藏图层与 opacity = 0 的图层直接跳过。
 */
export function compositeLayers(
  layers: readonly Layer[],
  width: number,
  height: number,
): Uint32Array {
  const out = new Uint32Array(width * height)
  for (const layer of layers) {
    if (!layer.visible || layer.opacity === 0) continue
    if (layer.pixels.length !== width * height) {
      throw new Error(`图层 ${layer.id} 的像素长度与画布尺寸不一致`)
    }
    for (let i = 0; i < out.length; i += 1) {
      const source = layer.pixels[i]!
      if (alphaOf(source) === 0) continue
      out[i] = blendPixelOver(out[i]!, source, layer.opacity)
    }
  }
  return out
}

/** 最近邻整数倍放大：不引入插值颜色（PRD-F-012 / 开发文档 9）。 */
export function scaleNearestNeighbor(
  pixels: Uint32Array,
  width: number,
  height: number,
  factor: number,
): { pixels: Uint32Array; width: number; height: number } {
  if (!Number.isInteger(factor) || factor < 1) {
    throw new Error(`放大倍数必须是正整数，收到 ${String(factor)}`)
  }
  if (factor === 1) return { pixels, width, height }
  const outWidth = width * factor
  const outHeight = height * factor
  const out = new Uint32Array(outWidth * outHeight)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = pixels[y * width + x]!
      if (value === TRANSPARENT) continue
      for (let dy = 0; dy < factor; dy += 1) {
        const rowStart = (y * factor + dy) * outWidth + x * factor
        out.fill(value, rowStart, rowStart + factor)
      }
    }
  }
  return { pixels: out, width: outWidth, height: outHeight }
}

/** fit 尺度：长边不超过 maxLongEdge 的最大整数倍，至少为 1。 */
export function fitScaleFactor(width: number, height: number, maxLongEdge: number = 512): number {
  const longest = Math.max(width, height)
  if (longest <= 0) return 1
  return Math.max(1, Math.floor(maxLongEdge / longest))
}

/** 裁剪区域为独立像素缓冲（行优先）。 */
export function cropPixels(
  pixels: Uint32Array,
  width: number,
  height: number,
  region: { x: number; y: number; width: number; height: number },
): { pixels: Uint32Array; width: number; height: number } {
  const x0 = Math.max(0, region.x)
  const y0 = Math.max(0, region.y)
  const x1 = Math.min(width, region.x + region.width)
  const y1 = Math.min(height, region.y + region.height)
  const w = Math.max(0, x1 - x0)
  const h = Math.max(0, y1 - y0)
  if (w === 0 || h === 0) {
    return { pixels: new Uint32Array(0), width: 0, height: 0 }
  }
  const out = new Uint32Array(w * h)
  for (let y = 0; y < h; y += 1) {
    const from = (y0 + y) * width + x0
    out.set(pixels.subarray(from, from + w), y * w)
  }
  return { pixels: out, width: w, height: h }
}
