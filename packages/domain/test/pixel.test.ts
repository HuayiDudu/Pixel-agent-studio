import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  bounds,
  boundsFromInclusiveCorners,
  fromHexColor,
  isPixel,
  mul255,
  rgba,
  toHexColor,
  unpackRgba,
  withAlpha,
} from '@pas/domain'

describe('pixel 规范化', () => {
  it('按 0xRRGGBBAA 打包与解包', () => {
    assert.equal(rgba(0x12, 0x34, 0x56, 0x78), 0x12345678)
    assert.deepEqual(unpackRgba(0x12345678), { r: 0x12, g: 0x34, b: 0x56, a: 0x78 })
    assert.deepEqual(unpackRgba(rgba(255, 0, 0)), { r: 255, g: 0, b: 0, a: 255 })
  })

  it('最高位为 1 时仍是合法无符号像素', () => {
    const white = rgba(255, 255, 255, 255)
    assert.equal(white, 0xffffffff)
    assert.equal(isPixel(white), true)
    assert.equal(white > 0, true)
    assert.equal(unpackRgba(white).r, 255)
  })

  it('拒绝越界分量', () => {
    assert.throws(() => rgba(256, 0, 0, 255), RangeError)
    assert.throws(() => rgba(0, 0, 0, -1), RangeError)
    assert.throws(() => rgba(0, 0, 1.5, 0), RangeError)
  })

  it('withAlpha 只改 alpha，保留颜色', () => {
    const value = withAlpha(rgba(10, 20, 30, 255), 0)
    assert.deepEqual(unpackRgba(value), { r: 10, g: 20, b: 30, a: 0 })
  })

  it('十六进制往返', () => {
    assert.equal(toHexColor(rgba(0x0a, 0x0b, 0x0c)), '#0a0b0c')
    assert.equal(toHexColor(rgba(0x0a, 0x0b, 0x0c, 0x00)), '#0a0b0c00')
    assert.equal(fromHexColor('#0a0b0c'), rgba(0x0a, 0x0b, 0x0c))
    assert.equal(fromHexColor('#abc'), rgba(0xaa, 0xbb, 0xcc))
    assert.throws(() => fromHexColor('#12345'), RangeError)
  })

  it('mul255 使用定点四舍五入', () => {
    assert.equal(mul255(255, 255), 255)
    assert.equal(mul255(0, 255), 0)
    assert.equal(mul255(128, 255), 128)
    assert.equal(mul255(255, 128), 128)
    assert.equal(mul255(1, 128), 1) // 0.5019 → 1
    assert.equal(mul255(1, 1), 0) // 0.0039 → 0
  })

  it('拒绝非法像素值', () => {
    assert.equal(isPixel(-1), false)
    assert.equal(isPixel(0x1_0000_0000), false)
    assert.equal(isPixel(1.5), false)
    assert.equal(isPixel('0'), false)
  })
})

describe('bounds', () => {
  it('包含端点构造与空矩形', () => {
    assert.deepEqual(bounds(0, 0, 0, 0), { x: 0, y: 0, width: 0, height: 0 })
    assert.deepEqual(boundsFromInclusiveCorners(3, 4, 3, 4), { x: 3, y: 4, width: 1, height: 1 })
    assert.deepEqual(boundsFromInclusiveCorners(5, 1, 2, 3), { x: 2, y: 1, width: 4, height: 3 })
  })

  it('拒绝负数与小数', () => {
    assert.throws(() => bounds(0, 0, -1, 0))
    assert.throws(() => bounds(0.5, 0, 1, 1))
  })
})
