import { type Bounds, type Layer, clampBoundsToCanvas, isEmptyBounds } from '@pas/domain'
import { type Raster, copyRegion, layerAsRaster, pasteRegion, regionsEqual } from './raster.ts'

/**
 * 逆补丁：某图层在某个矩形区域内的原始像素。
 *
 * 约定（开发文档 9）：任何写像素命令都先在脏区域抓拍逆补丁再写入，
 * 失败时按补丁原样还原，因此“命令失败”绝不留下部分像素。
 */
export interface RegionPatch {
  readonly layerId: string
  readonly bounds: Bounds
  readonly before: Uint32Array
}

export interface AtomicEdit<T> {
  /** null 表示像素没有变化（例如颜色相同、区域为空）。 */
  readonly patch: RegionPatch | null
  readonly result: T
  readonly changedBounds: Bounds | null
}

/**
 * 在 region 内执行像素写入，并把该区域的原始像素作为逆补丁返回。
 *
 * - region 外的写入不在补丁保护范围内，调用方必须先把目标限制在 region 内；
 * - mutate 抛错时按补丁还原后原样抛出；
 * - 写入后像素没有变化则返回 patch = null，避免产生空版本。
 */
export function withRegionPatch<T>(
  raster: Raster,
  layerId: string,
  region: Bounds,
  mutate: () => T,
): AtomicEdit<T> {
  const clipped = clampBoundsToCanvas(region, raster.width, raster.height)
  if (isEmptyBounds(clipped)) {
    return { patch: null, result: mutate(), changedBounds: null }
  }
  const before = copyRegion(raster, clipped)
  let result: T
  try {
    result = mutate()
  } catch (error) {
    pasteRegion(raster, clipped, before)
    throw error
  }
  const after = copyRegion(raster, clipped)
  if (regionsEqual(before, after)) {
    return { patch: null, result, changedBounds: null }
  }
  return {
    patch: { layerId, bounds: clipped, before },
    result,
    changedBounds: clipped,
  }
}

/** 撤销：把补丁区域的像素写回命令执行前的状态。 */
export function restorePatch(raster: Raster, patch: RegionPatch): void {
  pasteRegion(raster, patch.bounds, patch.before)
}

/** 撤销（图层形态的便捷入口）：按画布尺寸定位图层像素缓冲。 */
export function restoreLayerPatch(
  layer: Layer,
  canvas: { readonly width: number; readonly height: number },
  patch: RegionPatch,
): void {
  restorePatch(layerAsRaster(layer, canvas.width, canvas.height), patch)
}
