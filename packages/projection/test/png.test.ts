import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { rgba } from '@pas/domain'
import { decodePng, encodePng, encodePngScanlines } from '@pas/projection'

function pixelsOf(width: number, height: number, values: number[]): Uint32Array {
  assert.equal(values.length, width * height)
  return new Uint32Array(values)
}

describe('PNG 编码', () => {
  it('RGBA 像素往返一致', () => {
    const pixels = pixelsOf(3, 2, [
      rgba(255, 0, 0, 255),
      rgba(0, 255, 0, 128),
      rgba(0, 0, 255, 0),
      rgba(1, 2, 3, 4),
      rgba(255, 255, 255, 255),
      rgba(10, 20, 30, 40),
    ])
    const png = encodePng(3, 2, pixels)
    const decoded = decodePng(png)
    assert.equal(decoded.width, 3)
    assert.equal(decoded.height, 2)
    assert.deepEqual([...decoded.pixels], [...pixels])
  })

  it('带签名的标准 PNG 头', () => {
    const png = encodePng(1, 1, pixelsOf(1, 1, [rgba(1, 2, 3, 4)]))
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    assert.equal(png.toString('ascii', 12, 16), 'IHDR')
  })

  it('拒绝像素数量与尺寸不符', () => {
    assert.throws(() => encodePng(2, 2, new Uint32Array(3)), /像素数量与尺寸不符/)
  })
})

describe('PNG 解码：过滤器', () => {
  const width = 2
  const height = 2
  const pixels = [
    rgba(10, 20, 30, 255),
    rgba(40, 50, 60, 255),
    rgba(70, 80, 90, 255),
    rgba(100, 110, 120, 255),
  ]
  const stride = width * 4

  function unfilteredRows(): Buffer {
    const RAW = Buffer.alloc(stride * height)
    for (let i = 0; i < pixels.length; i += 1) {
      const value = pixels[i]!
      RAW[i * 4] = (value >>> 24) & 0xff
      RAW[i * 4 + 1] = (value >>> 16) & 0xff
      RAW[i * 4 + 2] = (value >>> 8) & 0xff
      RAW[i * 4 + 3] = value & 0xff
    }
    return RAW
  }

  function applyFilter(filter: number, row: number): Buffer {
    const RAW = unfilteredRows()
    const out = Buffer.alloc(stride + 1)
    out[0] = filter
    for (let i = 0; i < stride; i += 1) {
      const x = RAW[row * stride + i]!
      const left = i >= 4 ? RAW[row * stride + i - 4]! : 0
      const up = row > 0 ? RAW[(row - 1) * stride + i]! : 0
      const upLeft = row > 0 && i >= 4 ? RAW[(row - 1) * stride + i - 4]! : 0
      let predicted = 0
      if (filter === 1) predicted = left
      else if (filter === 2) predicted = up
      else if (filter === 3) predicted = (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
      }
      out[1 + i] = (x - predicted) & 0xff
    }
    return out
  }

  for (const filter of [0, 1, 2, 3, 4]) {
    it(`filter ${filter} 能正确还原`, () => {
      const raw = Buffer.concat([applyFilter(filter, 0), applyFilter(filter, 1)])
      const decoded = decodePng(encodePngScanlines(width, height, 4, raw))
      assert.deepEqual([...decoded.pixels], pixels)
    })
  }

  it('灰度与 RGB 输入转换成 RGBA', () => {
    // 2×1 RGB：第一行 filter 0，像素 (1,3,0) 与 (255,255,255)
    const rgb = Buffer.from([0, 1, 3, 0, 255, 255, 255])
    const decodedRgb = decodePng(encodePngScanlines(2, 1, 3, rgb))
    assert.deepEqual([...decodedRgb.pixels], [rgba(1, 3, 0, 255), rgba(255, 255, 255, 255)])

    // 1×1 灰度
    const gray = Buffer.from([0, 128])
    const decodedGray = decodePng(encodePngScanlines(1, 1, 1, gray))
    assert.deepEqual([...decodedGray.pixels], [rgba(128, 128, 128, 255)])
  })

  it('非 PNG 数据被拒绝', () => {
    assert.throws(() => decodePng(Buffer.from('not a png')), /不是合法的 PNG/)
  })
})
