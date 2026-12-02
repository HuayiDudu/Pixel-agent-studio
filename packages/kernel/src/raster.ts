import {
  DomainError,
  type Bounds,
  type Layer,
  type Pixel,
  TRANSPARENT,
  clampBoundsToCanvas,
  forEachPixelInBounds,
  isEmptyBounds,
} from '@pas/domain'

export interface Point {
  readonly x: number
  readonly y: number
}

export interface Raster {
  readonly width: number
  readonly height: number
  readonly pixels: Uint32Array
}

export function createRaster(width: number, height: number, fill: Pixel = TRANSPARENT): Raster {
  const pixels = new Uint32Array(width * height)
  if (fill !== TRANSPARENT) pixels.fill(fill)
  return { width, height, pixels }
}

export function layerAsRaster(layer: Layer, width: number, height: number): Raster {
  if (layer.pixels.length !== width * height) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `图层 ${layer.id} 像素长度 ${layer.pixels.length} 与画布 ${width}×${height} 不一致`,
    )
  }
  return { width, height, pixels: layer.pixels }
}

export function indexOf(width: number, x: number, y: number): number {
  return y * width + x
}

export function inRaster(raster: Raster, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < raster.width && y < raster.height
}

/**
 * 读取像素；越界返回全透明。
 * 越界不抛错：指针可能移出画布，写命令按裁剪处理（PRD-F-024 的选区/边界规则）。
 */
export function getPixel(raster: Raster, x: number, y: number): Pixel {
  if (!inRaster(raster, x, y)) return TRANSPARENT
  return raster.pixels[y * raster.width + x]!
}

export function setPixel(raster: Raster, x: number, y: number, pixel: Pixel): void {
  if (!inRaster(raster, x, y)) return
  raster.pixels[y * raster.width + x] = pixel
}

/** 抓取矩形区域（已裁剪到画布），返回行优先副本。 */
export function copyRegion(raster: Raster, region: Bounds): Uint32Array {
  const clipped = clampBoundsToCanvas(region, raster.width, raster.height)
  if (isEmptyBounds(clipped)) return new Uint32Array(0)
  const out = new Uint32Array(clipped.width * clipped.height)
  let cursor = 0
  forEachPixelInBounds(clipped, (x, y) => {
    out[cursor] = raster.pixels[y * raster.width + x]!
    cursor += 1
  })
  return out
}

/** 将行优先数据写回矩形区域；区域必须已经落在画布内。 */
export function pasteRegion(raster: Raster, region: Bounds, data: Uint32Array): void {
  if (data.length !== region.width * region.height) {
    throw new DomainError('INVALID_ARGUMENT', '区域数据长度与边界不匹配')
  }
  let cursor = 0
  forEachPixelInBounds(region, (x, y) => {
    raster.pixels[y * raster.width + x] = data[cursor]!
    cursor += 1
  })
}

export function fillRegion(raster: Raster, region: Bounds, pixel: Pixel): void {
  const clipped = clampBoundsToCanvas(region, raster.width, raster.height)
  if (isEmptyBounds(clipped)) return
  forEachPixelInBounds(clipped, (x, y) => {
    raster.pixels[y * raster.width + x] = pixel
  })
}

/** 像素级相等比较；用于判定一次操作是否真的产生了变化。 */
export function regionsEqual(a: Uint32Array, b: Uint32Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}
