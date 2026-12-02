import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bounds, boundsFromInclusiveCorners, intersectBounds, unionBounds, clampBoundsToCanvas, isEmptyBounds, translateBounds, forEachPixelInBounds } from '@pas/domain'
import { MaskBuilder, maskBoundary } from '../src/mask.ts'
import { bresenham, ellipseMask, rectMask, stampSquare } from '../src/geometry.ts'

describe('bresenham', () => {
  it('水平、垂直线包含两个端点', () => {
    assert.deepEqual(bresenham({ x: 0, y: 2 }, { x: 4, y: 2 }), [
      { x: 0, y: 2 },
      { x: 1, y: 2 },
      { x: 2, y: 2 },
      { x: 3, y: 2 },
      { x: 4, y: 2 },
    ])
    assert.deepEqual(bresenham({ x: 3, y: 0 }, { x: 3, y: 3 }), [
      { x: 3, y: 0 },
      { x: 3, y: 1 },
      { x: 3, y: 2 },
      { x: 3, y: 3 },
    ])
  })

  it('45 度对角线逐格前进', () => {
    assert.deepEqual(bresenham({ x: 0, y: 0 }, { x: 3, y: 3 }), [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 2 },
      { x: 3, y: 3 },
    ])
  })

  it('起终点相同只产生一个像素', () => {
    assert.deepEqual(bresenham({ x: 5, y: 5 }, { x: 5, y: 5 }), [{ x: 5, y: 5 }])
  })

  it('方向相反时可逆（像素集合一致）', () => {
    const forward = bresenham({ x: 1, y: 1 }, { x: 6, y: 4 })
    const backward = bresenham({ x: 6, y: 4 }, { x: 1, y: 1 })
    assert.deepEqual(
      forward.map((p) => `${p.x},${p.y}`).sort(),
      backward.map((p) => `${p.x},${p.y}`).sort(),
    )
  })
})

describe('stampSquare', () => {
  it('尺寸 1 只盖一个像素', () => {
    const builder = new MaskBuilder(8, 8)
    stampSquare(builder, { x: 3, y: 3 }, 1)
    assert.deepEqual(builder.build().bounds, { x: 3, y: 3, width: 1, height: 1 })
  })

  it('尺寸 3 以中心对称覆盖 3×3', () => {
    const builder = new MaskBuilder(8, 8)
    stampSquare(builder, { x: 3, y: 3 }, 3)
    assert.deepEqual(builder.build().bounds, { x: 2, y: 2, width: 3, height: 3 })
  })

  it('贴边时按画布裁剪', () => {
    const builder = new MaskBuilder(8, 8)
    stampSquare(builder, { x: 0, y: 0 }, 3)
    assert.deepEqual(builder.build().bounds, { x: 0, y: 0, width: 2, height: 2 })
  })
})

describe('rectMask', () => {
  it('fill 覆盖包含右下端点的整个矩形', () => {
    const builder = new MaskBuilder(8, 8)
    rectMask(builder, { x: 1, y: 1 }, { x: 3, y: 2 }, 'fill')
    assert.deepEqual(builder.build().bounds, { x: 1, y: 1, width: 3, height: 2 })
    assert.equal([...builder.build().bits].filter((v) => v === 1).length, 6)
  })

  it('stroke 只画外框', () => {
    const builder = new MaskBuilder(8, 8)
    rectMask(builder, { x: 0, y: 0 }, { x: 4, y: 4 }, 'stroke')
    const filled = [...builder.build().bits].filter((v) => v === 1).length
    assert.equal(filled, 16) // 5×5 外框
  })

  it('端点顺序不影响结果', () => {
    const a = new MaskBuilder(8, 8)
    const b = new MaskBuilder(8, 8)
    rectMask(a, { x: 4, y: 3 }, { x: 1, y: 1 }, 'fill')
    rectMask(b, { x: 1, y: 1 }, { x: 4, y: 3 }, 'fill')
    assert.deepEqual(a.build().bits, b.build().bits)
  })
})

describe('ellipseMask', () => {
  it('5×5 只去掉四个角', () => {
    const builder = new MaskBuilder(8, 8)
    ellipseMask(builder, { x: 0, y: 0 }, { x: 4, y: 4 }, 'fill')
    const rows: string[] = []
    for (let y = 0; y < 5; y += 1) {
      let row = ''
      for (let x = 0; x < 5; x += 1) row += builder.has(x, y) ? '#' : '.'
      rows.push(row)
    }
    assert.deepEqual(rows, ['.###.', '#####', '#####', '#####', '.###.'])
  })

  it('描边是填充结果的外边界子集', () => {
    const fill = new MaskBuilder(8, 8)
    ellipseMask(fill, { x: 0, y: 0 }, { x: 6, y: 4 }, 'fill')
    const stroke = new MaskBuilder(8, 8)
    ellipseMask(stroke, { x: 0, y: 0 }, { x: 6, y: 4 }, 'stroke')
    const fillMask = fill.build()
    const strokeMask = stroke.build()
    for (let i = 0; i < strokeMask.bits.length; i += 1) {
      if (strokeMask.bits[i] === 1) assert.equal(fillMask.bits[i], 1)
    }
    assert.ok([...strokeMask.bits].filter((v) => v === 1).length < [...fillMask.bits].filter((v) => v === 1).length)
  })

  it('单点椭圆退化成一个像素', () => {
    const builder = new MaskBuilder(8, 8)
    ellipseMask(builder, { x: 2, y: 2 }, { x: 2, y: 2 }, 'fill')
    assert.deepEqual(builder.build().bounds, { x: 2, y: 2, width: 1, height: 1 })
  })

  it('左右上下对称', () => {
    const builder = new MaskBuilder(8, 8)
    ellipseMask(builder, { x: 0, y: 0 }, { x: 4, y: 6 }, 'fill')
    for (let y = 0; y <= 6; y += 1) {
      for (let x = 0; x <= 4; x += 1) {
        assert.equal(builder.has(x, y), builder.has(4 - x, y))
        assert.equal(builder.has(x, y), builder.has(x, 6 - y))
      }
    }
  })
})

describe('maskBoundary', () => {
  it('单个像素的边界就是自身', () => {
    const builder = new MaskBuilder(4, 4)
    builder.set(1, 1)
    const boundary = maskBoundary(builder.build()).build()
    assert.equal(boundary.bits[1 * 4 + 1], 1)
    assert.equal([...boundary.bits].filter((v) => v === 1).length, 1)
  })
})

describe('bounds 组合', () => {
  it('求交与求并', () => {
    const a = bounds(0, 0, 4, 4)
    const b = bounds(2, 2, 4, 4)
    assert.deepEqual(intersectBounds(a, b), { x: 2, y: 2, width: 2, height: 2 })
    assert.deepEqual(unionBounds(a, b), { x: 0, y: 0, width: 6, height: 6 })
    assert.ok(isEmptyBounds(intersectBounds(a, bounds(10, 10, 2, 2))))
  })

  it('裁剪到画布与平移', () => {
    assert.deepEqual(clampBoundsToCanvas(bounds(-2, -2, 6, 6), 8, 8), { x: 0, y: 0, width: 4, height: 4 })
    assert.deepEqual(translateBounds(bounds(1, 1, 2, 2), -3, 4), { x: -2, y: 5, width: 2, height: 2 })
  })

  it('包含端点构造的结果宽高至少为 1', () => {
    assert.deepEqual(boundsFromInclusiveCorners(0, 0, 0, 0), { x: 0, y: 0, width: 1, height: 1 })
  })

  it('行优先遍历顺序固定', () => {
    const seen: string[] = []
    forEachPixelInBounds(bounds(1, 1, 2, 2), (x, y) => seen.push(`${x},${y}`))
    assert.deepEqual(seen, ['1,1', '2,1', '1,2', '2,2'])
  })
})
