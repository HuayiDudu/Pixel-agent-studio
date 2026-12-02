import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TRANSPARENT, rgba, type Layer, withAlpha, selectBounds, bounds } from '@pas/domain'
import {
  eraseStroke,
  fillArea,
  moveSelectionContent,
  paintEllipse,
  paintLine,
  paintRect,
  paintStroke,
  regionColorHistogram,
} from '../src/ops.ts'
import { restoreLayerPatch } from '../src/patch.ts'
import { layerAsRaster } from '../src/raster.ts'
import { hashLayer, makeLayer, pixelAt, countOpaque } from './helpers.ts'

const CANVAS = { width: 8, height: 8 }
const RED = rgba(255, 0, 0, 255)
const BLUE = rgba(0, 0, 255, 255)

describe('画笔', () => {
  it('单点写入正确像素并返回逆补丁', () => {
    const layer = makeLayer()
    const result = paintStroke(layer, CANVAS, [{ x: 3, y: 4 }], { color: RED })
    assert.equal(pixelAt(layer, 8, 3, 4), RED)
    assert.deepEqual(result.changedBounds, { x: 3, y: 4, width: 1, height: 1 })
    assert.equal(result.patch?.bounds.x, 3)
    assert.equal(result.patch?.before.length, 1)
  })

  it('多点连线是连续的（相邻点差不超过 1）', () => {
    const layer = makeLayer()
    paintStroke(layer, CANVAS, [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], { color: RED })
    assert.equal(countOpaque(layer), 11) // 6 + 6 - 1 重角
    assert.equal(pixelAt(layer, 8, 2, 0), RED)
    assert.equal(pixelAt(layer, 8, 5, 3), RED)
  })

  it('笔尖尺寸 3 覆盖 3×3', () => {
    const layer = makeLayer()
    paintStroke(layer, CANVAS, [{ x: 4, y: 4 }], { color: RED, size: 3 })
    assert.equal(countOpaque(layer), 9)
    assert.equal(pixelAt(layer, 8, 3, 3), RED)
    assert.equal(pixelAt(layer, 8, 5, 5), RED)
  })

  it('相同命令重复执行结果一致（确定性）', () => {
    const a = makeLayer()
    const b = makeLayer()
    const points = [{ x: 1, y: 1 }, { x: 6, y: 3 }, { x: 2, y: 6 }]
    paintStroke(a, CANVAS, points, { color: RED, size: 2 })
    paintStroke(b, CANVAS, points, { color: RED, size: 2 })
    assert.equal(hashLayer(a, 8, 8), hashLayer(b, 8, 8))
  })

  it('空点序列是参数错误，且不写像素', () => {
    const layer = makeLayer()
    const before = hashLayer(layer, 8, 8)
    assert.throws(() => paintStroke(layer, CANVAS, [], { color: RED }), /至少需要一个点/)
    assert.equal(hashLayer(layer, 8, 8), before)
  })

  it('非整数坐标是参数错误，且不写像素', () => {
    const layer = makeLayer()
    const before = hashLayer(layer, 8, 8)
    assert.throws(() => paintStroke(layer, CANVAS, [{ x: 1.5, y: 1 }], { color: RED }), /整数/)
    assert.equal(hashLayer(layer, 8, 8), before)
  })

  it('画布外的点被裁剪而不是报错', () => {
    const layer = makeLayer()
    const result = paintStroke(layer, CANVAS, [{ x: -2, y: 0 }, { x: 2, y: 0 }], { color: RED })
    assert.equal(result.changedBounds?.x, 0)
    assert.equal(result.changedBounds?.width, 3)
  })
})

describe('选区裁剪', () => {
  it('只写入选区内的像素', () => {
    const layer = makeLayer()
    const selection = selectBounds('s', bounds(2, 2, 2, 2))
    paintStroke(layer, CANVAS, [{ x: 1, y: 1 }, { x: 6, y: 6 }], { color: RED, selection })
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const inside = x >= 2 && x < 4 && y >= 2 && y < 4
        if (!inside) assert.equal(pixelAt(layer, 8, x, y), TRANSPARENT, `(${x},${y}) 不应被写入`)
      }
    }
    assert.equal(countOpaque(layer), 2)
  })

  it('填充同样遵守选区边界', () => {
    const layer = makeLayer()
    const selection = selectBounds('s', bounds(0, 0, 3, 8))
    fillArea(layer, CANVAS, 0, 0, { color: RED, selection })
    assert.equal(countOpaque(layer), 24)
    assert.equal(pixelAt(layer, 8, 7, 0), TRANSPARENT)
  })
})

describe('橡皮', () => {
  it('把 alpha 置 0 但保留颜色分量', () => {
    const layer = makeLayer()
    paintStroke(layer, CANVAS, [{ x: 1, y: 1 }], { color: RED })
    eraseStroke(layer, CANVAS, [{ x: 1, y: 1 }])
    assert.equal(pixelAt(layer, 8, 1, 1), withAlpha(RED, 0))
    assert.notEqual(pixelAt(layer, 8, 1, 1), TRANSPARENT)
  })

  it('擦除已经是透明的区域不产生版本', () => {
    const layer = makeLayer()
    const result = eraseStroke(layer, CANVAS, [{ x: 1, y: 1 }])
    assert.equal(result.patch, null)
    assert.equal(result.changedBounds, null)
  })
})

describe('线条、矩形、椭圆', () => {
  it('直线端点包含在结果内', () => {
    const layer = makeLayer()
    paintLine(layer, CANVAS, { x: 1, y: 1 }, { x: 5, y: 1 }, { color: RED })
    assert.equal(pixelAt(layer, 8, 1, 1), RED)
    assert.equal(pixelAt(layer, 8, 5, 1), RED)
    assert.equal(countOpaque(layer), 5)
  })

  it('矩形 fill 与 stroke 的像素数符合已知答案', () => {
    const fillLayer = makeLayer()
    paintRect(fillLayer, CANVAS, { x: 0, y: 0 }, { x: 3, y: 3 }, { color: RED, mode: 'fill' })
    assert.equal(countOpaque(fillLayer), 16)

    const strokeLayer = makeLayer()
    paintRect(strokeLayer, CANVAS, { x: 0, y: 0 }, { x: 3, y: 3 }, { color: RED, mode: 'stroke' })
    assert.equal(countOpaque(strokeLayer), 12)
    assert.equal(pixelAt(strokeLayer, 8, 1, 1), TRANSPARENT)
  })

  it('椭圆填充符合 5×5 已知答案', () => {
    const layer = makeLayer()
    paintEllipse(layer, CANVAS, { x: 0, y: 0 }, { x: 4, y: 4 }, { color: RED, mode: 'fill' })
    assert.equal(countOpaque(layer), 21)
    assert.equal(pixelAt(layer, 8, 0, 0), TRANSPARENT) // 角被切掉
    assert.equal(pixelAt(layer, 8, 2, 0), RED)
  })

  it('形状越界时被裁剪且补丁范围不超出画布', () => {
    const layer = makeLayer()
    const result = paintRect(layer, CANVAS, { x: 6, y: 6 }, { x: 12, y: 12 }, { color: RED, mode: 'fill' })
    assert.deepEqual(result.changedBounds, { x: 6, y: 6, width: 2, height: 2 })
  })
})

describe('填充', () => {
  it('封闭矩形内部被填充且不泄漏', () => {
    const layer = makeLayer()
    paintRect(layer, CANVAS, { x: 1, y: 1 }, { x: 5, y: 5 }, { color: BLUE, mode: 'stroke' })
    fillArea(layer, CANVAS, 3, 3, { color: RED })
    assert.equal(pixelAt(layer, 8, 3, 3), RED)
    assert.equal(pixelAt(layer, 8, 0, 0), TRANSPARENT, '外部不应被填充')
    assert.equal(pixelAt(layer, 8, 1, 1), BLUE, '边框保持原色')
  })

  it('填充目标已是同色时不产生版本', () => {
    const layer = makeLayer()
    paintStroke(layer, CANVAS, [{ x: 0, y: 0 }], { color: RED })
    const result = fillArea(layer, CANVAS, 0, 0, { color: RED })
    assert.equal(result.patch, null)
  })

  it('全画布填充', () => {
    const layer = makeLayer()
    fillArea(layer, CANVAS, 0, 0, { color: RED })
    assert.equal(countOpaque(layer), 64)
  })

  it('4 连通不会穿过对角缝隙', () => {
    const layer = makeLayer()
    // 两条对角线把画布切成四个三角形
    paintStroke(layer, CANVAS, [{ x: 0, y: 0 }, { x: 7, y: 7 }], { color: BLUE })
    paintStroke(layer, CANVAS, [{ x: 7, y: 0 }, { x: 0, y: 7 }], { color: BLUE })
    fillArea(layer, CANVAS, 2, 0, { color: RED })
    // 只填上三角（y < x 且 x + y < 7），其它三角形不受影响
    assert.equal(pixelAt(layer, 8, 3, 1), RED)
    assert.equal(pixelAt(layer, 8, 0, 3), TRANSPARENT)
    assert.equal(pixelAt(layer, 8, 7, 4), TRANSPARENT)
  })

  it('起点在选区外时不做任何事', () => {
    const layer = makeLayer()
    const selection = selectBounds('s', bounds(4, 4, 2, 2))
    const result = fillArea(layer, CANVAS, 0, 0, { color: RED, selection })
    assert.equal(result.patch, null)
  })
})

describe('选区移动', () => {
  function block(layer: Layer): void {
    paintRect(layer, CANVAS, { x: 1, y: 1 }, { x: 2, y: 2 }, { color: RED, mode: 'fill' })
  }

  it('内容移动到新位置并清空源区域', () => {
    const layer = makeLayer()
    block(layer)
    const result = moveSelectionContent(layer, CANVAS, bounds(1, 1, 2, 2), 3, 2)
    assert.equal(pixelAt(layer, 8, 1, 1), TRANSPARENT)
    assert.equal(pixelAt(layer, 8, 4, 3), RED)
    assert.deepEqual(result.selectionBounds, { x: 4, y: 3, width: 2, height: 2 })
  })

  it('负偏移与边界裁剪', () => {
    const layer = makeLayer()
    block(layer)
    const result = moveSelectionContent(layer, CANVAS, bounds(1, 1, 2, 2), -2, -1)
    assert.deepEqual(result.selectionBounds, { x: 0, y: 0, width: 1, height: 2 })
    assert.equal(pixelAt(layer, 8, 0, 0), RED)
    assert.equal(pixelAt(layer, 8, 0, 1), RED)
  })

  it('与自身重叠时先复制后清空，结果正确', () => {
    const layer = makeLayer()
    paintRect(layer, CANVAS, { x: 1, y: 1 }, { x: 3, y: 3 }, { color: RED, mode: 'fill' })
    moveSelectionContent(layer, CANVAS, bounds(1, 1, 3, 3), 1, 1)
    // (1,1) 源被清空；(2,2) 由复制内容覆盖
    assert.equal(pixelAt(layer, 8, 1, 1), TRANSPARENT)
    assert.equal(pixelAt(layer, 8, 2, 2), RED)
    assert.equal(pixelAt(layer, 8, 4, 4), RED)
  })

  it('偏移为 0 不产生版本', () => {
    const layer = makeLayer()
    block(layer)
    const result = moveSelectionContent(layer, CANVAS, bounds(1, 1, 2, 2), 0, 0)
    assert.equal(result.patch, null)
  })

  it('空选区移动是参数错误', () => {
    const layer = makeLayer()
    assert.throws(() => moveSelectionContent(layer, CANVAS, bounds(20, 20, 2, 2), 1, 1), /选区为空/)
  })
})

describe('原子性', () => {
  it('操作过程中抛错时像素完全回滚', () => {
    const layer = makeLayer()
    const before = hashLayer(layer, 8, 8)
    // 选区裁剪阶段就失败：非法 size
    assert.throws(() => paintStroke(layer, CANVAS, [{ x: 1, y: 1 }], { color: RED, size: 0 }), /笔尖尺寸/)
    assert.equal(hashLayer(layer, 8, 8), before)
  })

  it('逆补丁可以把图层还原到操作前', () => {
    const layer = makeLayer()
    paintRect(layer, CANVAS, { x: 2, y: 2 }, { x: 5, y: 5 }, { color: BLUE, mode: 'fill' })
    const before = hashLayer(layer, 8, 8)
    const result = paintLine(layer, CANVAS, { x: 0, y: 0 }, { x: 7, y: 7 }, { color: RED })
    assert.notEqual(hashLayer(layer, 8, 8), before)
    assert.ok(result.patch)
    restoreLayerPatch(layer, CANVAS, result.patch)
    assert.equal(hashLayer(layer, 8, 8), before)
  })
})

describe('区域统计', () => {
  it('按数量排序并限制条目数', () => {
    const layer = makeLayer()
    paintRect(layer, CANVAS, { x: 0, y: 0 }, { x: 1, y: 1 }, { color: RED, mode: 'fill' })
    const histogram = regionColorHistogram(layerAsRaster(layer, 8, 8), bounds(0, 0, 8, 8), 2)
    assert.equal(histogram.length, 2)
    assert.deepEqual(histogram[0], { color: TRANSPARENT, count: 60 })
    assert.deepEqual(histogram[1], { color: RED, count: 4 })
  })
})
