import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bounds, createDocument, rgba, type DocumentState } from '@pas/domain'
import { compositeLayers, hashPixels } from '@pas/kernel'
import {
  ViewCache,
  buildPerceptionTree,
  colorStats,
  decodePng,
  encodePng,
  renderView,
  resolveViewScale,
  viewKey,
  describeRegion,
} from '@pas/projection'

function documentWithPaint(): DocumentState {
  const document = createDocument({ id: 'doc_test', width: 8, height: 8 })
  // 直接改像素：本测试只关心投影，不关心命令层。
  const layer = document.layers[0]!
  layer.pixels[0] = rgba(255, 0, 0, 255)
  layer.pixels[1] = rgba(0, 255, 0, 255)
  layer.pixels[8] = rgba(0, 0, 255, 255)
  return { ...document, revision: 3 }
}

describe('resolveViewScale', () => {
  it('fit 取长边不超过 512 的整数倍，1× 永远保留原尺寸', () => {
    assert.equal(resolveViewScale('fit', 64, 64), 8)
    assert.equal(resolveViewScale('fit', 512, 512), 1)
    assert.equal(resolveViewScale('fit', 300, 100), 1)
    assert.equal(resolveViewScale(1, 300, 100), 1)
    assert.equal(resolveViewScale(4, 8, 8), 4)
  })

  it('拒绝非法尺度', () => {
    assert.throws(() => resolveViewScale(3 as never, 8, 8), /不支持的尺度/)
  })
})

describe('renderView', () => {
  it('1× 全画布：PNG 解码回与内核合成逐位一致', () => {
    const document = documentWithPaint()
    const view = renderView(document, { scale: 1 })
    assert.equal(view.scale, 1)
    assert.equal(view.width, 8)
    assert.equal(view.height, 8)
    const decoded = decodePng(view.png)
    assert.equal(decoded.width, 8)
    assert.equal(decoded.height, 8)
    const composite = compositeLayers(document.layers, document.width, document.height)
    assert.equal(hashPixels(8, 8, decoded.pixels), hashPixels(8, 8, composite))
  })

  it('整数倍放大只复制像素，不产生新颜色', () => {
    const document = documentWithPaint()
    const view = renderView(document, { scale: 4 })
    assert.equal(view.width, 32)
    const decoded = decodePng(view.png)
    // 三种颜色 + 透明，放大不应增加任何新颜色
    assert.equal(new Set([...decoded.pixels]).size, 4)
  })

  it('region 限定输出边界', () => {
    const document = documentWithPaint()
    const view = renderView(document, { scale: 1, region: bounds(0, 0, 2, 2) })
    assert.deepEqual(view.bounds, { x: 0, y: 0, width: 2, height: 2 })
    assert.equal(view.width, 2)
    const decoded = decodePng(view.png)
    assert.deepEqual([...decoded.pixels], [rgba(255, 0, 0, 255), rgba(0, 255, 0, 255), rgba(0, 0, 255, 255), 0])
  })

  it('layerIds 只投影指定图层', () => {
    const document = documentWithPaint()
    const blank = { ...document.layers[0]!, id: 'layer_2', name: 'top', pixels: new Uint32Array(64) }
    const withTwo = { ...document, layers: [document.layers[0]!, blank] }
    const view = renderView(withTwo, { scale: 1, layerIds: ['layer_2'] })
    const decoded = decodePng(view.png)
    assert.equal([...decoded.pixels].every((value) => value === 0), true)
    // 指定底下那层时又能看到像素
    const bottom = decodePng(renderView(withTwo, { scale: 1, layerIds: [document.layers[0]!.id] }).png)
    assert.equal([...bottom.pixels].every((value) => value === 0), false)
  })

  it('空区域或不存在图层时报错', () => {
    const document = documentWithPaint()
    assert.throws(() => renderView(document, { scale: 1, region: bounds(20, 20, 2, 2) }), /观察区域为空/)
    assert.throws(() => renderView(document, { scale: 1, layerIds: ['nope'] }), /没有可用于投影的图层/)
  })
})

describe('viewKey 与缓存', () => {
  it('同版本同选项 key 稳定，换版本或尺度 key 变化', () => {
    const document = documentWithPaint()
    const a = viewKey(document, { scale: 1 })
    assert.equal(viewKey(document, { scale: 1 }), a)
    assert.notEqual(viewKey({ ...document, revision: 4 }, { scale: 1 }), a)
    assert.notEqual(viewKey(document, { scale: 2 }), a)
    assert.notEqual(viewKey(document, { scale: 1, region: bounds(0, 0, 2, 2) }), a)
  })

  it('缓存按容量淘汰最旧', () => {
    const cache = new ViewCache(2)
    const document = documentWithPaint()
    for (const scale of [1, 2, 4] as const) {
      const view = renderView(document, { scale })
      cache.set(viewKey(document, { scale }), view, document.revision)
    }
    assert.equal(cache.size, 2)
    assert.equal(cache.get(viewKey(document, { scale: 1 })), undefined)
    assert.ok(cache.get(viewKey(document, { scale: 4 })))
  })
})

describe('感知树', () => {
  it('包含 editor 与 scene 两个根，图层节点带活动标记', () => {
    const document = documentWithPaint()
    const tree = buildPerceptionTree(document, {
      lease: { holder: 'agent', state: 'writing', generation: 2 },
    })
    assert.deepEqual([...tree.roots], ['editor', 'scene'])
    const editorRoot = tree.nodes[0]
    assert.equal(editorRoot?.role, 'editor')
    const flat = flatten(tree.nodes)
    const layerNode = flat.find((node) => node.role === 'layer' && node.kind === 'layer')
    assert.ok(layerNode)
    assert.equal((layerNode?.state as { active?: boolean }).active, true)
    const leaseNode = flat.find((node) => node.role === 'lease')
    assert.equal((leaseNode?.state as { holder?: string }).holder, 'agent')
  })

  it('命名对象挂在所属图层下，未命名栅格不被推断成物体', () => {
    const document = documentWithPaint()
    const node = {
      id: 'node_1',
      kind: 'named-object' as const,
      name: 'window',
      bounds: bounds(0, 0, 1, 1),
      layerIds: [document.layers[0]!.id],
      source: { actor: 'agent' as const, operationId: 'op_1' },
    }
    const raster = {
      id: 'node_2',
      kind: 'unnamed-raster' as const,
      name: 'imported-1',
      bounds: bounds(1, 0, 1, 1),
      layerIds: [],
      source: { actor: 'system' as const, operationId: 'op_import' },
    }
    const tree = buildPerceptionTree({ ...document, nodes: [node, raster] })
    const flat = flatten(tree.nodes)
    const objectNode = flat.find((item) => item.id === 'node_1')
    assert.equal(objectNode?.role, 'object')
    assert.equal(objectNode?.name, 'window')
    const rasterNode = flat.find((item) => item.id === 'node_2')
    assert.equal(rasterNode?.role, 'region')
    assert.match(String(rasterNode?.name), /imported/)
  })

  it('深度限制会截断并标记 truncated', () => {
    const document = documentWithPaint()
    const shallow = buildPerceptionTree(document, { depth: 1 })
    assert.equal(shallow.truncated, true)
    const deep = buildPerceptionTree(document, { depth: 3 })
    assert.equal(deep.truncated, false)
  })

  it('拒绝超出范围的深度', () => {
    const document = documentWithPaint()
    assert.throws(() => buildPerceptionTree(document, { depth: 13 }), /treeDepth/)
  })

  it('includeEditor=false 时只有 scene', () => {
    const document = documentWithPaint()
    const tree = buildPerceptionTree(document, { includeEditor: false })
    assert.deepEqual([...tree.roots], ['scene'])
  })
})

describe('区域统计与降级描述', () => {
  it('统计颜色分布与非空范围，排序稳定', () => {
    const document = documentWithPaint()
    const stats = colorStats(document.layers[0]!.pixels, 8, bounds(0, 0, 8, 8), 3)
    assert.equal(stats.pixels, 64)
    assert.equal(stats.nonEmptyPixels, 3)
    assert.deepEqual(stats.nonEmptyBounds, { x: 0, y: 0, width: 2, height: 2 })
    assert.equal(stats.colors[0]?.count, 61)
    assert.equal(stats.colors.length, 3)
  })

  it('describeRegion 返回结构化摘要', () => {
    const document = documentWithPaint()
    const description = describeRegion(document, bounds(0, 0, 4, 4), 2)
    assert.equal(description.pixels, 16)
    assert.equal(description.colors.length, 2)
  })
})

function flatten(nodes: readonly { children?: readonly unknown[] }[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const walk = (list: readonly unknown[]) => {
    for (const item of list) {
      const node = item as Record<string, unknown>
      out.push(node)
      if (Array.isArray(node.children)) walk(node.children as readonly unknown[])
    }
  }
  walk(nodes)
  return out
}

describe('PNG 与视图的一致性', () => {
  it('同一文档两次渲染字节完全相同', () => {
    const document = documentWithPaint()
    const a = renderView(document, { scale: 2 })
    const b = renderView(document, { scale: 2 })
    assert.deepEqual(Buffer.from(a.png), Buffer.from(b.png))
  })

  it('导出用的 1× PNG 与 encodePng 直接编码一致', () => {
    const document = documentWithPaint()
    const view = renderView(document, { scale: 1 })
    const composite = compositeLayers(document.layers, document.width, document.height)
    const direct = encodePng(document.width, document.height, composite)
    assert.deepEqual(Buffer.from(view.png), Buffer.from(direct))
  })
})
