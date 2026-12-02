import { deflateSync, inflateSync } from 'node:zlib'
import { DomainError, type Pixel } from '@pas/domain'

/**
 * 最小 PNG 编解码（A2）。
 *
 * 编码：RGBA8、非交错、filter 0；解码：位深 8、非交错、colorType 0/2/4/6。
 * 不做伽马/ICC/隔行扫描——像素画导出只需要"逐位一致"，多余特性只会引入不确定性。
 */

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBytes = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
  return Buffer.concat([length, typeBytes, data, crc])
}

/**
 * 低层编码：把已按 PNG 扫描线排好的原始数据（每行 1 字节 filter + 像素）打包。
 * 导出它是为了让解码器能用每一种 filter 类型构造测试用例。
 */
export function encodePngScanlines(width: number, height: number, channels: 1 | 2 | 3 | 4, raw: Buffer): Buffer {
  const colorType = { 1: 0, 2: 4, 3: 2, 4: 6 }[channels]
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.writeUInt8(8, 8) // bit depth
  ihdr.writeUInt8(colorType, 9)
  ihdr.writeUInt8(0, 10) // compression
  ihdr.writeUInt8(0, 11) // filter
  ihdr.writeUInt8(0, 12) // interlace
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** 把 RGBA8 像素编码为 PNG。 */
export function encodePng(width: number, height: number, pixels: Uint32Array): Buffer {
  if (pixels.length !== width * height) {
    throw new DomainError('INVALID_ARGUMENT', `像素数量与尺寸不符：${pixels.length} ≠ ${width * height}`)
  }
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1)
    raw[rowStart] = 0 // filter: None
    for (let x = 0; x < width; x += 1) {
      const pixel = pixels[y * width + x]!
      const offset = rowStart + 1 + x * 4
      raw[offset] = (pixel >>> 24) & 0xff
      raw[offset + 1] = (pixel >>> 16) & 0xff
      raw[offset + 2] = (pixel >>> 8) & 0xff
      raw[offset + 3] = pixel & 0xff
    }
  }
  return encodePngScanlines(width, height, 4, raw)
}

export interface DecodedPng {
  readonly width: number
  readonly height: number
  readonly pixels: Uint32Array
}

/** 把像素编码成 base64(RGBA8)，供应用层的 import_pixels 命令使用。 */
export function pixelsToRgbaBase64(pixels: Uint32Array): string {
  const bytes = Buffer.allocUnsafe(pixels.length * 4)
  for (let i = 0; i < pixels.length; i += 1) {
    const pixel = pixels[i]!
    const offset = i * 4
    bytes[offset] = (pixel >>> 24) & 0xff
    bytes[offset + 1] = (pixel >>> 16) & 0xff
    bytes[offset + 2] = (pixel >>> 8) & 0xff
    bytes[offset + 3] = pixel & 0xff
  }
  return bytes.toString('base64')
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function unfilter(
  raw: Buffer,
  width: number,
  height: number,
  channels: number,
): Buffer {
  const stride = width * channels
  if (raw.length !== (stride + 1) * height) {
    throw new DomainError('RECOVERY_REQUIRED', 'PNG 数据长度与尺寸不符')
  }
  const out = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!
    const rowIn = y * (stride + 1) + 1
    const rowOut = y * stride
    const priorOut = (y - 1) * stride
    for (let i = 0; i < stride; i += 1) {
      const x = raw[rowIn + i]!
      const left = i >= channels ? out[rowOut + i - channels]! : 0
      const up = y > 0 ? out[priorOut + i]! : 0
      const upLeft = y > 0 && i >= channels ? out[priorOut + i - channels]! : 0
      let value: number
      switch (filter) {
        case 0:
          value = x
          break
        case 1:
          value = x + left
          break
        case 2:
          value = x + up
          break
        case 3:
          value = x + ((left + up) >> 1)
          break
        case 4:
          value = x + paeth(left, up, upLeft)
          break
        default:
          throw new DomainError('RECOVERY_REQUIRED', `不支持的 PNG 过滤器：${filter}`)
      }
      out[rowOut + i] = value & 0xff
    }
  }
  return out
}

/** 解码 PNG 为 RGBA8 像素。支持位深 8、非交错、灰度/灰度+alpha/RGB/RGBA。 */
export function decodePng(bytes: Uint8Array): DecodedPng {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(SIGNATURE)) {
    throw new DomainError('RECOVERY_REQUIRED', '不是合法的 PNG 文件')
  }
  let offset = 8
  let width = 0
  let height = 0
  let channels = 4
  let colorType = 6
  const idat: Buffer[] = []
  let sawHeader = false

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > buffer.length) throw new DomainError('RECOVERY_REQUIRED', 'PNG 块长度越界')
    const data = buffer.subarray(dataStart, dataEnd)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      const bitDepth = data.readUInt8(8)
      colorType = data.readUInt8(9)
      const compression = data.readUInt8(10)
      const interlace = data.readUInt8(12)
      if (bitDepth !== 8 || compression !== 0 || interlace !== 0) {
        throw new DomainError('INVALID_ARGUMENT', '只支持位深 8、非交错、无压缩过滤的 PNG')
      }
      channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType] ?? 0
      if (channels === 0) throw new DomainError('INVALID_ARGUMENT', `不支持的 PNG 颜色类型：${colorType}`)
      sawHeader = true
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data))
    } else if (type === 'IEND') {
      break
    }
    offset = dataEnd + 4
  }
  if (!sawHeader || idat.length === 0) {
    throw new DomainError('RECOVERY_REQUIRED', 'PNG 缺少 IHDR 或 IDAT')
  }
  const inflated = inflateSync(Buffer.concat(idat))
  const rows = unfilter(inflated, width, height, channels)
  const pixels = new Uint32Array(width * height)
  for (let i = 0; i < pixels.length; i += 1) {
    let r: number
    let g: number
    let b: number
    let a = 255
    const base = i * channels
    if (colorType === 6) {
      r = rows[base]!
      g = rows[base + 1]!
      b = rows[base + 2]!
      a = rows[base + 3]!
    } else if (colorType === 2) {
      r = rows[base]!
      g = rows[base + 1]!
      b = rows[base + 2]!
    } else if (colorType === 4) {
      r = rows[base]!
      g = r
      b = r
      a = rows[base + 1]!
    } else {
      r = rows[base]!
      g = r
      b = r
    }
    pixels[i] = ((r * 0x1000000 + g * 0x10000 + b * 0x100 + a) >>> 0) as Pixel
  }
  return { width, height, pixels }
}
