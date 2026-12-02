import { alphaOf, blueOf, greenOf, redOf } from '@pas/domain'

/**
 * 确定性像素哈希：两路 FNV-1a 32 位拼成 16 位十六进制。
 *
 * 用途是“同一 revision 的像素是否一致”（AC-16）：Node、浏览器、PNG 导出都要相等。
 * 哈希按 RGBA 字节顺序喂入，不依赖平台字节序。
 */
const OFFSET_A = 0x811c9dc5
const OFFSET_B = 0x01000193
const PRIME = 0x01000193

function fnv1a32(seed: number, bytes: readonly number[]): number {
  let hash = seed >>> 0
  for (const byte of bytes) {
    hash ^= byte
    hash = Math.imul(hash, PRIME) >>> 0
  }
  return hash >>> 0
}

function toHex8(value: number): string {
  return (value >>> 0).toString(16).padStart(8, '0')
}

export function hashPixels(width: number, height: number, pixels: Uint32Array): string {
  const header = [width & 0xff, (width >> 8) & 0xff, height & 0xff, (height >> 8) & 0xff]
  let a = fnv1a32(OFFSET_A, header)
  let b = fnv1a32(OFFSET_B ^ width, header)
  for (let i = 0; i < pixels.length; i += 1) {
    const pixel = pixels[i]!
    const bytes = [redOf(pixel), greenOf(pixel), blueOf(pixel), alphaOf(pixel)]
    a = fnv1a32(a, bytes)
    b = fnv1a32(b ^ (i & 0xff), bytes)
  }
  return `${toHex8(a)}${toHex8(b)}`
}

/** 序列化稳定化辅助：任何对象按 key 排序后参与哈希，避免 key 顺序影响结果。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

export function hashJson(value: unknown): string {
  const bytes = [...stableStringify(value)].map((char) => char.codePointAt(0)! & 0xff)
  return `${toHex8(fnv1a32(OFFSET_A, bytes))}${toHex8(fnv1a32(OFFSET_B, bytes))}`
}
