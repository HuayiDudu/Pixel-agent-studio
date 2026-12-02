import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  activeLayer,
  cloneDocument,
  createDocument,
  rgba,
  validateDocument,
  MAX_LAYERS,
  createSelection,
  clipToSelection,
  selectBounds,
  bounds,
  clearSelection,
} from '@pas/domain'

describe('createDocument', () => {
  it('默认一个图层、16 色默认调色板、无选区、revision 0', () => {
    const doc = createDocument({ id: 'doc_1', width: 32, height: 16 })
    assert.equal(doc.layers.length, 1)
    assert.equal(doc.layers[0]?.pixels.length, 32 * 16)
    assert.equal(doc.palette.entries.length, 16)
    assert.equal(doc.selection.bounds, null)
    assert.equal(doc.revision, 0)
    assert.equal(doc.activeLayerId, 'layer_0')
    validateDocument(doc)
  })

  it('拒绝非法尺寸', () => {
    assert.throws(() => createDocument({ id: 'd', width: 0, height: 8 }), /必须在/)
    assert.throws(() => createDocument({ id: 'd', width: 513, height: 8 }), /必须在/)
    assert.throws(() => createDocument({ id: 'd', width: 8.5, height: 8 }), /整数/)
  })

  it('背景色填充全画布', () => {
    const doc = createDocument({ id: 'd', width: 4, height: 4, background: rgba(1, 2, 3, 255) })
    assert.equal(doc.layers[0]?.pixels.every((v) => v === rgba(1, 2, 3, 255)), true)
  })
})

describe('validateDocument 不变量', () => {
  it('图层像素长度必须匹配', () => {
    const doc = createDocument({ id: 'd', width: 4, height: 4 })
    const badLayer = { ...doc.layers[0]!, pixels: new Uint32Array(3) }
    assert.throws(() => validateDocument({ ...doc, layers: [badLayer] }), /像素长度/)
  })

  it('图层数上限 16', () => {
    const doc = cloneDocument(createDocument({ id: 'd', width: 2, height: 2 }))
    const base = doc.layers[0]!
    const layers = Array.from({ length: MAX_LAYERS + 1 }, (_, i) => ({
      ...base,
      id: `layer_${i}`,
      pixels: new Uint32Array(base.pixels),
    }))
    const over = { ...doc, layers, activeLayerId: 'layer_0' }
    assert.throws(() => validateDocument(over), /图层数/)
  })

  it('活动图层必须存在；无图层时必须为 null', () => {
    const doc = cloneDocument(createDocument({ id: 'd', width: 2, height: 2 }))
    assert.throws(() => validateDocument({ ...doc, activeLayerId: 'nope' }), /活动图层不存在/)
    assert.throws(() => validateDocument({ ...doc, activeLayerId: null }), /必须有活动图层/)
    assert.doesNotThrow(() => validateDocument({ ...doc, layers: [], activeLayerId: null }))
  })

  it('透明度必须在 0—255', () => {
    const doc = createDocument({ id: 'd', width: 2, height: 2 })
    const badLayer = { ...doc.layers[0]!, opacity: 256 }
    assert.throws(() => validateDocument({ ...doc, layers: [badLayer] }), /透明度/)
  })

  it('选区必须位于文档内', () => {
    const doc = createDocument({ id: 'd', width: 4, height: 4 })
    const bad = { ...doc, selection: { id: 's', bounds: bounds(3, 3, 2, 2) } }
    assert.throws(() => validateDocument(bad), /选区/)
  })

  it('activeLayer 返回当前图层', () => {
    const doc = createDocument({ id: 'd', width: 2, height: 2 })
    assert.equal(activeLayer(doc)?.id, 'layer_0')
  })
})

describe('cloneDocument', () => {
  it('深拷贝像素，修改副本不影响原文档', () => {
    const doc = createDocument({ id: 'd', width: 2, height: 2, background: rgba(9, 9, 9) })
    const copy = cloneDocument(doc)
    copy.layers[0]!.pixels[0] = 0
    assert.equal(doc.layers[0]?.pixels[0], rgba(9, 9, 9))
  })
})

describe('selection 工具', () => {
  it('空选择不裁剪，有选择时求交', () => {
    const empty = createSelection('s')
    assert.deepEqual(clipToSelection(bounds(0, 0, 8, 8), empty), { x: 0, y: 0, width: 8, height: 8 })
    const active = selectBounds('s', bounds(2, 2, 4, 4))
    assert.deepEqual(clipToSelection(bounds(0, 0, 8, 8), active), { x: 2, y: 2, width: 4, height: 4 })
    assert.equal(clearSelection(active).bounds, null)
  })

  it('空矩形选择被规范化为 null', () => {
    assert.equal(selectBounds('s', bounds(2, 2, 0, 4)).bounds, null)
  })
})

describe('命令结果', () => {
  it('命令契约已移出领域层（应用层负责）', async () => {
    const domain = await import('@pas/domain')
    assert.equal('commandSucceeded' in domain, false)
    assert.equal('CommandEnvelope' in domain, false)
  })
})
