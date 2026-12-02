/**
 * 像素值规范。
 *
 * 位序固定为 0xRRGGBBAA，与平台字节序无关：所有快照、哈希、PNG 编码都必须经过
 * 本文件的 pack / unpack，禁止把 Uint32Array 直接当作字节序列写出。
 * 该选择写入架构记录 ARC-10（TypeScript 全栈、跨端确定性）。
 */
export type Pixel = number

export interface Rgba {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

export const TRANSPARENT: Pixel = 0x00000000
export const OPAQUE_BLACK: Pixel = 0x000000ff
export const OPAQUE_WHITE: Pixel = 0xffffffff

export const PIXEL_MAX = 0xffffffff

function assertByte(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new RangeError(`${label} 必须是 0—255 的整数，收到 ${String(value)}`)
  }
}

/** 构造一个像素；默认不透明。 */
export function rgba(r: number, g: number, b: number, a: number = 255): Pixel {
  assertByte(r, 'r')
  assertByte(g, 'g')
  assertByte(b, 'b')
  assertByte(a, 'a')
  return ((r * 0x1000000 + g * 0x10000 + b * 0x100 + a) >>> 0) as Pixel
}

export function packRgba(color: Rgba): Pixel {
  return rgba(color.r, color.g, color.b, color.a)
}

export function unpackRgba(pixel: Pixel): Rgba {
  const p = pixel >>> 0
  return {
    r: (p >>> 24) & 0xff,
    g: (p >>> 16) & 0xff,
    b: (p >>> 8) & 0xff,
    a: p & 0xff,
  }
}

export function redOf(pixel: Pixel): number {
  return (pixel >>> 24) & 0xff
}

export function greenOf(pixel: Pixel): number {
  return (pixel >>> 16) & 0xff
}

export function blueOf(pixel: Pixel): number {
  return (pixel >>> 8) & 0xff
}

export function alphaOf(pixel: Pixel): number {
  return pixel & 0xff
}

export function withAlpha(pixel: Pixel, alpha: number): Pixel {
  assertByte(alpha, 'alpha')
  return (((pixel >>> 0) & 0xffffff00) | alpha) >>> 0
}

/**
 * 亮度混合的定点乘法：round(a * b / 255)，四舍五入。
 *
 * 使用 (a*b + 127) / 255 的整数形式，保证 Node 与浏览器得到逐位一致的结果；
 * 因为 a*b/255 的小数部分不可能是 0.5（255 为奇数），舍入方向不存在歧义。
 */
export function mul255(a: number, b: number): number {
  return Math.floor((a * b + 127) / 255)
}

/** 判断是否为合法像素值（0—0xFFFFFFFF 的整数）。 */
export function isPixel(value: unknown): value is Pixel {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= PIXEL_MAX
}

/** 转为 `#rrggbb` 或 `#rrggbbaa`（alpha 小于 255 时补全），用于日志与调色板展示。 */
export function toHexColor(pixel: Pixel): string {
  const p = pixel >>> 0
  const hex = p.toString(16).padStart(8, '0')
  const alpha = p & 0xff
  return alpha === 0xff ? `#${hex.slice(0, 6)}` : `#${hex}`
}

/** 解析 `#rgb` / `#rrggbb` / `#rrggbbaa`，省略 alpha 时视为不透明。 */
export function fromHexColor(hex: string): Pixel {
  const match = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(hex.trim())
  if (!match || match[1] === undefined) {
    throw new RangeError(`无法解析颜色：${hex}`)
  }
  const body = match[1]
  if (body.length === 3) {
    const [r, g, b] = [body[0], body[1], body[2]].map((c) => parseInt(`${c}${c}`, 16))
    return rgba(r as number, g as number, b as number, 255)
  }
  const r = parseInt(body.slice(0, 2), 16)
  const g = parseInt(body.slice(2, 4), 16)
  const b = parseInt(body.slice(4, 6), 16)
  const a = body.length === 8 ? parseInt(body.slice(6, 8), 16) : 255
  return rgba(r, g, b, a)
}
