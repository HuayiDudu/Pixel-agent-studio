import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type Layer, TRANSPARENT, alphaOf, createLayer, rgba, unpackRgba } from '@pas/domain'
import {
  blendPixelOver,
  compositeLayers,
  cropPixels,
  fitScaleFactor,
  scaleNearestNeighbor,
} from '../src/composite.ts'
import { hashPixels } from '../src/hash.ts'

const RED_OPAQUE = rgba(255, 0, 0, 255)
const BLUE_OPAQUE = rgba(0, 0, 255, 255)

describe('blendPixelOver 已知答案', () => {
  it('源透明时保持目标不变', () => {
    assert.equal(blendPixelOver(BLUE_OPAQUE, TRANSPARENT), BLUE_OPAQUE)
    assert.equal(blendPixelOver(BLUE_OPAQUE, rgba(1, 2, 3, 0)), BLUE_OPAQUE)
  })

  it('源不透明时直接替换', () => {
    assert.equal(blendPixelOver(BLUE_OPAQUE, RED_OPAQUE), RED_OPAQUE)
    assert.equal(blendPixelOver(TRANSPARENT, RED_OPAQUE), RED_OPAQUE)
  })

  it('50% 源覆盖不透明目标：红 128 / 蓝 127', () => {
    const result = blendPixelOver(BLUE_OPAQUE, rgba(255, 0, 0, 128))
    assert.deepEqual(unpackRgba(result), { r: 128, g: 0, b: 127, a: 255 })
  })

  it('图层透明度 128 的白色画在透明底上：alpha 128', () => {
    const result = blendPixelOver(TRANSPARENT, rgba(255, 255, 255, 255), 128)
    assert.deepEqual(unpackRgba(result), { r: 255, g: 255, b: 255, a: 128 })
  })

  it('透明度 0 的图层不参与合成', () => {
    assert.equal(blendPixelOver(BLUE_OPAQUE, RED_OPAQUE, 0), BLUE_OPAQUE)
  })

  it('输出 alpha 落在 0—255', () => {
    for (let a = 0; a <= 255; a += 17) {
      for (let o = 0; o <= 255; o += 51) {
        const out = blendPixelOver(rgba(10, 20, 30, a), rgba(200, 100, 50, 255 - a), o)
        const alpha = alphaOf(out)
        assert.ok(alpha >= 0 && alpha <= 255)
      }
    }
  })
})

describe('compositeLayers', () => {
  function layer(over: Partial<Layer> & { id: string }): Layer {
    const base = createLayer({ id: over.id, width: 2, height: 1 })
    for (let i = 0; i < base.pixels.length; i += 1) base.pixels[i] = TRANSPARENT
    return { ...base, ...over }
  }

  it('从底到顶合成：上层不透明像素覆盖下层', () => {
    const bottom = layer({ id: 'bottom' })
    bottom.pixels[0] = BLUE_OPAQUE
    const top = layer({ id: 'top' })
    top.pixels[0] = RED_OPAQUE
    const out = compositeLayers([bottom, top], 2, 1)
    assert.equal(out[0], RED_OPAQUE)
  })

  it('隐藏图层被跳过', () => {
    const bottom = layer({ id: 'bottom' })
    bottom.pixels[0] = BLUE_OPAQUE
    const hidden = { ...layer({ id: 'hidden' }), visible: false }
    hidden.pixels[0] = RED_OPAQUE
    const out = compositeLayers([bottom, hidden], 2, 1)
    assert.equal(out[0], BLUE_OPAQUE)
  })

  it('透明度 0 与 255 的边界', () => {
    const zero = { ...layer({ id: 'zero' }), opacity: 0 }
    zero.pixels[0] = RED_OPAQUE
    const full = { ...layer({ id: 'full' }), opacity: 255 }
    full.pixels[0] = BLUE_OPAQUE
    const out = compositeLayers([zero, full], 2, 1)
    assert.equal(out[0], BLUE_OPAQUE)
  })

  it('空图层列表得到全透明画布', () => {
    const out = compositeLayers([], 4, 3)
    assert.equal(out.length, 12)
    assert.equal(out.every((v) => v === TRANSPARENT), true)
  })
})

/** 参考实现：与 kernel 走不同表达式，用于交叉校验整数合成公式。 */
function referenceOver(destination: number, source: number, opacity: number): number {
  const srcAlpha = Math.round((((source & 0xff) * opacity) / 255))
  if (srcAlpha === 0) return destination >>> 0
  const dstAlpha = destination & 0xff
  if (srcAlpha === 255) return (((source & 0xffffff00) | 255) >>> 0)
  const weight = Math.round((dstAlpha * (255 - srcAlpha)) / 255)
  const outAlpha = srcAlpha + weight
  if (outAlpha === 0) return 0
  const channel = (shift: number) => {
    const sc = (source >>> shift) & 0xff
    const dc = (destination >>> shift) & 0xff
    return Math.round((sc * srcAlpha + dc * weight) / outAlpha)
  }
  return ((channel(24) * 0x1000000 + channel(16) * 0x10000 + channel(8) * 0x100 + outAlpha) >>> 0)
}

function lcg(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

describe('确定性', () => {
  it('随机文档上 kernel 合成与参考实现逐像素一致', () => {
    const random = lcg(20261202)
    for (let trial = 0; trial < 20; trial += 1) {
      const width = 1 + Math.floor(random() * 8)
      const height = 1 + Math.floor(random() * 8)
      const layers: Layer[] = []
      const count = 1 + Math.floor(random() * 3)
      for (let i = 0; i < count; i += 1) {
        const created = createLayer({ id: `l${i}`, width, height })
        for (let p = 0; p < created.pixels.length; p += 1) {
          created.pixels[p] = rgba(
            Math.floor(random() * 256),
            Math.floor(random() * 256),
            Math.floor(random() * 256),
            Math.floor(random() * 256),
          )
        }
        layers.push({ ...created, opacity: Math.floor(random() * 256), visible: random() > 0.2 })
      }
      const kernel = compositeLayers(layers, width, height)
      const expected = new Uint32Array(width * height)
      for (const item of layers) {
        if (!item.visible || item.opacity === 0) continue
        for (let i = 0; i < expected.length; i += 1) {
          expected[i] = referenceOver(expected[i]!, item.pixels[i]!, item.opacity)
        }
      }
      assert.equal(hashPixels(width, height, kernel), hashPixels(width, height, expected))
    }
  })

  it('同一图层序列重复合成哈希相同', () => {
    const layerA = createLayer({ id: 'a', width: 4, height: 4, fill: rgba(10, 20, 30, 200) })
    const layerB = createLayer({ id: 'b', width: 4, height: 4, fill: rgba(200, 100, 50, 128) })
    const first = compositeLayers([layerA, layerB], 4, 4)
    const second = compositeLayers([layerA, layerB], 4, 4)
    assert.equal(hashPixels(4, 4, first), hashPixels(4, 4, second))
  })
})

describe('最近邻缩放', () => {
  it('2 倍放大逐像素复制，不产生新颜色', () => {
    const layer = createLayer({ id: 'a', width: 2, height: 1 })
    layer.pixels[0] = RED_OPAQUE
    layer.pixels[1] = BLUE_OPAQUE
    const scaled = scaleNearestNeighbor(layer.pixels, 2, 1, 2)
    assert.equal(scaled.width, 4)
    assert.equal(scaled.height, 2)
    assert.deepEqual([...scaled.pixels], [RED_OPAQUE, RED_OPAQUE, BLUE_OPAQUE, BLUE_OPAQUE, RED_OPAQUE, RED_OPAQUE, BLUE_OPAQUE, BLUE_OPAQUE])
  })

  it('1 倍返回同一缓冲', () => {
    const layer = createLayer({ id: 'a', width: 2, height: 2 })
    const scaled = scaleNearestNeighbor(layer.pixels, 2, 2, 1)
    assert.equal(scaled.pixels, layer.pixels)
  })

  it('fit 取长边不超过 512 的最大整数倍', () => {
    assert.equal(fitScaleFactor(64, 64, 512), 8)
    assert.equal(fitScaleFactor(512, 512, 512), 1)
    assert.equal(fitScaleFactor(300, 100, 512), 1)
    assert.equal(fitScaleFactor(100, 50, 512), 5)
  })
})

describe('裁剪', () => {
  it('裁剪区域尺寸与内容正确', () => {
    const layer = createLayer({ id: 'a', width: 4, height: 4 })
    layer.pixels[0] = RED_OPAQUE
    const cropped = cropPixels(layer.pixels, 4, 4, { x: 0, y: 0, width: 2, height: 2 })
    assert.equal(cropped.width, 2)
    assert.equal(cropped.height, 2)
    assert.equal(cropped.pixels[0], RED_OPAQUE)
  })

  it('越界裁剪返回空缓冲', () => {
    const layer = createLayer({ id: 'a', width: 4, height: 4 })
    const cropped = cropPixels(layer.pixels, 4, 4, { x: 10, y: 10, width: 2, height: 2 })
    assert.equal(cropped.pixels.length, 0)
  })
})
