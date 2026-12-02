import { type Bounds, EMPTY_BOUNDS, isEmptyBounds } from '@pas/domain'

/**
 * 单通道位图掩码：一次操作要写哪些像素。
 *
 * 所有几何算法先产出掩码（纯整数判定），再由统一的写入路径落到图层，
 * 保证“同一输入 → 同一像素集合”，也让脏区域/逆补丁的范围可以提前算出来。
 */
export interface Mask {
  readonly width: number
  readonly height: number
  readonly bits: Uint8Array
  readonly bounds: Bounds
}

export class MaskBuilder {
  readonly width: number
  readonly height: number
  readonly bits: Uint8Array
  private minX = Number.POSITIVE_INFINITY
  private minY = Number.POSITIVE_INFINITY
  private maxX = Number.NEGATIVE_INFINITY
  private maxY = Number.NEGATIVE_INFINITY

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.bits = new Uint8Array(width * height)
  }

  /** 画布外坐标直接丢弃（指针移出画布不算错误）。 */
  set(x: number, y: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return
    const index = y * this.width + x
    if (this.bits[index] === 1) return
    this.bits[index] = 1
    if (x < this.minX) this.minX = x
    if (y < this.minY) this.minY = y
    if (x > this.maxX) this.maxX = x
    if (y > this.maxY) this.maxY = y
  }

  has(x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return false
    return this.bits[y * this.width + x] === 1
  }

  isEmpty(): boolean {
    return this.maxX < this.minX || isEmptyBounds(this.boundsUnsafe())
  }

  private boundsUnsafe(): Bounds {
    if (this.maxX < this.minX || this.maxY < this.minY) return EMPTY_BOUNDS
    return {
      x: this.minX,
      y: this.minY,
      width: this.maxX - this.minX + 1,
      height: this.maxY - this.minY + 1,
    }
  }

  build(): Mask {
    return {
      width: this.width,
      height: this.height,
      bits: this.bits,
      bounds: this.boundsUnsafe(),
    }
  }
}

/** 掩码的 1 像素外边界（4 邻接），用于矩形的 stroke 模式。 */
export function maskBoundary(mask: Mask): MaskBuilder {
  const builder = new MaskBuilder(mask.width, mask.height)
  const b = mask.bounds
  if (isEmptyBounds(b)) return builder
  for (let y = b.y; y < b.y + b.height; y += 1) {
    for (let x = b.x; x < b.x + b.width; x += 1) {
      if (mask.bits[y * mask.width + x] !== 1) continue
      const west = x - 1 >= 0 && mask.bits[y * mask.width + (x - 1)] === 1
      const east = x + 1 < mask.width && mask.bits[y * mask.width + (x + 1)] === 1
      const north = y - 1 >= 0 && mask.bits[(y - 1) * mask.width + x] === 1
      const south = y + 1 < mask.height && mask.bits[(y + 1) * mask.width + x] === 1
      if (!west || !east || !north || !south) builder.set(x, y)
    }
  }
  return builder
}
