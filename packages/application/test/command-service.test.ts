import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { rgba, type DocumentState } from '@pas/domain'
import { compositeLayers, hashPixels } from '@pas/kernel'
import {
  createDocumentService,
  type ApplicationEvent,
  type DocumentService,
  type DocumentServiceOptions,
  type PersistencePort,
} from '@pas/application'
import { AGENT, USER, envelope, fakeClock, sequentialIds } from './helpers.ts'

const RED = rgba(255, 0, 0, 255)
const BLUE = rgba(0, 0, 255, 255)

interface Harness {
  readonly service: DocumentService
  readonly clock: ReturnType<typeof fakeClock>
  readonly events: ApplicationEvent[]
}

function harness(extra: Partial<DocumentServiceOptions> = {}): Harness {
  const clock = fakeClock()
  const events: ApplicationEvent[] = []
  const service = createDocumentService({
    clock,
    ids: sequentialIds(),
    events: { publish: (event) => events.push(event) },
    ...extra,
  })
  return { service, clock, events }
}

async function openDocument(context: Harness, width = 8, height = 8): Promise<{ documentId: string; revision: number }> {
  const created = await context.service.create({
    operationId: 'op_create',
    width,
    height,
    actor: AGENT,
  })
  const outcome = await context.service.leases.acquire({
    documentId: created.documentId,
    operationId: 'op_acquire',
    baseRevision: created.revision,
    actor: AGENT,
  })
  assert.equal(outcome.granted, true)
  return { documentId: created.documentId, revision: created.revision }
}

function document(context: Harness, documentId: string): DocumentState {
  return context.service.session(documentId).document
}

function hashOf(context: Harness, documentId: string): string {
  const doc = document(context, documentId)
  const composite = compositeLayers(doc.layers, doc.width, doc.height)
  return hashPixels(doc.width, doc.height, composite)
}

function pixelOf(context: Harness, documentId: string, x: number, y: number, layer = 0): number {
  const doc = document(context, documentId)
  return doc.layers[layer]!.pixels[y * doc.width + x] ?? 0
}

const DRAW_RED = {
  tool: 'brush' as const,
  points: [{ x: 1, y: 1 }],
  color: '#ff0000',
  size: 1,
}

describe('命令服务：编辑权与版本', () => {
  it('创建文档后没有编辑权时写入被拒绝，版本不变', async () => {
    const context = harness()
    const created = await context.service.create({ operationId: 'op_create', width: 8, height: 8, actor: AGENT })
    const result = await context.service.submit(
      'draw',
      envelope(created.documentId, 'op_draw', created.revision, DRAW_RED),
      AGENT,
    )
    assert.equal(result.ok, false)
    assert.equal(result.committed, false)
    assert.equal(result.error?.code, 'LEASE_HELD')
    assert.equal(document(context, created.documentId).revision, 0)
  })

  it('获取编辑权后写入成功，返回新版本与变更区域', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const result = await context.service.submit('draw', envelope(documentId, 'op_1', 0, DRAW_RED), AGENT)
    assert.equal(result.ok, true)
    assert.equal(result.committed, true)
    assert.equal(result.revision, 1)
    assert.deepEqual(result.changedBounds, [{ x: 1, y: 1, width: 1, height: 1 }])
    assert.equal(pixelOf(context, documentId, 1, 1), RED)
  })

  it('baseRevision 过期返回 REVISION_CONFLICT，且不写入', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const first = await context.service.submit('draw', envelope(documentId, 'op_1', 0, DRAW_RED), AGENT)
    assert.equal(first.ok, true)
    const stale = await context.service.submit(
      'draw',
      envelope(documentId, 'op_2', 0, { ...DRAW_RED, points: [{ x: 5, y: 5 }] }),
      AGENT,
    )
    assert.equal(stale.ok, false)
    assert.equal(stale.error?.code, 'REVISION_CONFLICT')
    assert.equal(document(context, documentId).revision, 1)
    assert.equal(pixelOf(context, documentId, 5, 5), 0)
  })

  it('用户接管后 Agent 的旧租约写入被拒绝', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const taken = await context.service.leases.acquire({
      documentId,
      operationId: 'op_takeover',
      baseRevision: 0,
      actor: USER,
    })
    assert.equal(taken.granted, true)
    const result = await context.service.submit('draw', envelope(documentId, 'op_1', 0, DRAW_RED), AGENT)
    assert.equal(result.ok, false)
    assert.equal(result.error?.code, 'LEASE_HELD')
  })

  it('同一文档的并发提交串行化：后者看到新版本', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const [a, b] = await Promise.all([
      context.service.submit('draw', envelope(documentId, 'op_a', 0, DRAW_RED), AGENT),
      context.service.submit('draw', envelope(documentId, 'op_b', 0, { ...DRAW_RED, points: [{ x: 2, y: 2 }] }), AGENT),
    ])
    assert.equal(a.ok, true)
    assert.equal(b.ok, false)
    assert.equal(b.error?.code, 'REVISION_CONFLICT')
    assert.equal(document(context, documentId).revision, 1)
  })
})

describe('命令服务：幂等与无操作', () => {
  it('同 operationId 同参数返回首次结果，不重复写入', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const request = envelope(documentId, 'op_1', 0, DRAW_RED)
    const first = await context.service.submit('draw', request, AGENT)
    const hashAfterFirst = hashOf(context, documentId)
    const replay = await context.service.submit('draw', request, AGENT)
    assert.deepEqual(replay, first)
    assert.equal(document(context, documentId).revision, 1)
    assert.equal(hashOf(context, documentId), hashAfterFirst)
  })

  it('同 operationId 不同参数返回 IDEMPOTENT_MISMATCH', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.submit('draw', envelope(documentId, 'op_1', 0, DRAW_RED), AGENT)
    const mismatch = await context.service.submit(
      'draw',
      envelope(documentId, 'op_1', 0, { ...DRAW_RED, color: '#0000ff' }),
      AGENT,
    )
    assert.equal(mismatch.ok, false)
    assert.equal(mismatch.error?.code, 'IDEMPOTENT_MISMATCH')
  })

  it('同 operationId 不同命令名也算不匹配', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.submit('draw', envelope(documentId, 'op_1', 0, DRAW_RED), AGENT)
    const mismatch = await context.service.submit(
      'fill_region',
      envelope(documentId, 'op_1', 1, { x: 0, y: 0, color: '#00ff00' }),
      AGENT,
    )
    assert.equal(mismatch.error?.code, 'IDEMPOTENT_MISMATCH')
  })

  it('同色填充是无操作：ok=true、committed=false、版本不变', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.submit(
      'fill_region',
      envelope(documentId, 'op_1', 0, { x: 0, y: 0, color: '#00ff00' }),
      AGENT,
    )
    const again = await context.service.submit(
      'fill_region',
      envelope(documentId, 'op_2', 1, { x: 0, y: 0, color: '#00ff00' }),
      AGENT,
    )
    assert.equal(again.ok, true)
    assert.equal(again.committed, false)
    assert.equal(again.revision, 1)
    assert.equal(document(context, documentId).revision, 1)
  })
})

describe('命令服务：选区与绘制语义', () => {
  it('set_selection 产生版本与 selection.changed 事件', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const result = await context.service.submit(
      'set_selection',
      envelope(documentId, 'op_sel', 0, { bounds: { x: 2, y: 2, width: 2, height: 2 } }),
      AGENT,
    )
    assert.equal(result.revision, 1)
    assert.deepEqual(document(context, documentId).selection.bounds, { x: 2, y: 2, width: 2, height: 2 })
    const selectionEvent = context.events.find((event) => event.type === 'selection.changed')
    assert.ok(selectionEvent)
  })

  it('选区外的像素一个都不写', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.submit(
      'set_selection',
      envelope(documentId, 'op_sel', 0, { bounds: { x: 0, y: 0, width: 2, height: 2 } }),
      AGENT,
    )
    const result = await context.service.submit(
      'draw',
      envelope(documentId, 'op_line', 1, {
        tool: 'line',
        points: [{ x: 0, y: 0 }, { x: 7, y: 7 }],
        color: '#ff0000',
      }),
      AGENT,
    )
    assert.equal(result.ok, true)
    assert.deepEqual(result.changedBounds, [{ x: 0, y: 0, width: 2, height: 2 }])
    assert.equal(pixelOf(context, documentId, 7, 7), 0)
  })

  it('非法参数返回 INVALID_ARGUMENT 且不产生版本', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const result = await context.service.submit(
      'draw',
      envelope(documentId, 'op_bad', 0, { tool: 'brush', points: [], color: '#ff0000' }),
      AGENT,
    )
    assert.equal(result.ok, false)
    assert.equal(result.error?.code, 'INVALID_ARGUMENT')
    assert.equal(document(context, documentId).revision, 0)
  })

  it('业务容量超限返回 LIMIT_EXCEEDED', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const result = await context.service.submit(
      'draw',
      envelope(documentId, 'op_big', 0, { ...DRAW_RED, size: 99 }),
      AGENT,
    )
    assert.equal(result.error?.code, 'LIMIT_EXCEEDED')
  })

  it('未知命令返回 INVALID_ARGUMENT 并列出可用命令', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const result = await context.service.submit('teleport', envelope(documentId, 'op_x', 0, {}), AGENT)
    assert.equal(result.error?.code, 'INVALID_ARGUMENT')
    assert.ok(Array.isArray(result.error?.details?.available))
  })
})

describe('命令服务：结构管理', () => {
  it('新增图层成为活动图层，可再删除', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const added = await context.service.submit(
      'manage_layers',
      envelope(documentId, 'op_add', 0, { action: 'add', name: 'Ink' }),
      AGENT,
    )
    assert.equal(added.ok, true)
    const doc = document(context, documentId)
    assert.equal(doc.layers.length, 2)
    assert.equal(doc.layers[1]?.name, 'Ink')
    assert.equal(doc.activeLayerId, doc.layers[1]?.id)

    const removed = await context.service.submit(
      'manage_layers',
      envelope(documentId, 'op_remove', 1, { action: 'remove', layerId: doc.layers[1]!.id }),
      AGENT,
    )
    assert.equal(removed.ok, true)
    assert.equal(document(context, documentId).layers.length, 1)
  })

  it('删除最后一个图层后活动图层为 null，写入返回 INVALID_ARGUMENT', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const doc = document(context, documentId)
    await context.service.submit(
      'manage_layers',
      envelope(documentId, 'op_remove', 0, { action: 'remove', layerId: doc.layers[0]!.id }),
      AGENT,
    )
    assert.equal(document(context, documentId).activeLayerId, null)
    const draw = await context.service.submit('draw', envelope(documentId, 'op_draw', 1, DRAW_RED), AGENT)
    assert.equal(draw.error?.code, 'INVALID_ARGUMENT')
  })

  it('调色板新增与切换条目', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const added = await context.service.submit(
      'manage_palette',
      envelope(documentId, 'op_color', 0, { action: 'add', color: '#123456', name: 'night' }),
      AGENT,
    )
    assert.equal(added.ok, true)
    const doc = document(context, documentId)
    const entry = doc.palette.entries.find((item) => item.name === 'night')
    assert.ok(entry)
    const selected = await context.service.submit(
      'manage_palette',
      envelope(documentId, 'op_select', 1, { action: 'select', entryId: entry!.id }),
      AGENT,
    )
    assert.equal(selected.ok, true)
    assert.equal(document(context, documentId).palette.activeEntryId, entry!.id)
  })

  it('修改调色板不会重写既有像素', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.submit('fill_region', envelope(documentId, 'op_fill', 0, { x: 0, y: 0, color: '#123456' }), AGENT)
    const before = pixelOf(context, documentId, 3, 3)
    const doc = document(context, documentId)
    const entryId = doc.palette.entries[0]!.id
    await context.service.submit(
      'manage_palette',
      envelope(documentId, 'op_update', 1, { action: 'update', entryId, color: '#ff00ff' }),
      AGENT,
    )
    assert.equal(pixelOf(context, documentId, 3, 3), before)
  })

  it('语义节点创建后可读，删除不影响像素', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.submit('draw', envelope(documentId, 'op_draw', 0, DRAW_RED), AGENT)
    const created = await context.service.submit(
      'manage_semantic_nodes',
      envelope(documentId, 'op_node', 1, {
        action: 'create',
        name: 'window',
        bounds: { x: 1, y: 1, width: 1, height: 1 },
      }),
      AGENT,
    )
    assert.equal(created.ok, true)
    const node = document(context, documentId).nodes[0]
    assert.equal(node?.name, 'window')
    assert.equal(node?.kind, 'named-object')
    const before = hashOf(context, documentId)
    await context.service.submit(
      'manage_semantic_nodes',
      envelope(documentId, 'op_del', 2, { action: 'delete', nodeId: node!.id }),
      AGENT,
    )
    assert.equal(hashOf(context, documentId), before)
  })
})

describe('命令服务：撤销与重做', () => {
  it('撤销像素命令恢复到执行前的哈希，重做再次生效', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const empty = hashOf(context, documentId)
    await context.service.submit('draw', envelope(documentId, 'op_draw', 0, DRAW_RED), AGENT)
    const painted = hashOf(context, documentId)
    assert.notEqual(painted, empty)

    const undo = await context.service.submit(
      'undo',
      envelope(documentId, 'op_undo', 1, { target: { operationId: 'op_draw' } }),
      AGENT,
    )
    assert.equal(undo.ok, true)
    assert.equal(undo.revision, 2)
    assert.equal(hashOf(context, documentId), empty)

    const redo = await context.service.submit(
      'redo',
      envelope(documentId, 'op_redo', 2, { target: { operationId: 'op_draw' } }),
      AGENT,
    )
    assert.equal(redo.ok, true)
    assert.equal(redo.revision, 3)
    assert.equal(hashOf(context, documentId), painted)
  })

  it('撤销结构命令只恢复结构，不回滚像素', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.submit(
      'manage_layers',
      envelope(documentId, 'op_add', 0, { action: 'add', name: 'Ink' }),
      AGENT,
    )
    const painted = hashOf(context, documentId)
    await context.service.submit(
      'draw',
      envelope(documentId, 'op_draw', 1, { ...DRAW_RED, layerId: document(context, documentId).layers[1]!.id }),
      AGENT,
    )
    const undo = await context.service.submit(
      'undo',
      envelope(documentId, 'op_undo', 2, { target: { operationId: 'op_add' } }),
      AGENT,
    )
    assert.equal(undo.ok, true)
    const doc = document(context, documentId)
    assert.equal(doc.layers.length, 1)
    assert.equal(hashOf(context, documentId), painted)
  })

  it('撤销不存在的命令返回 INVALID_ARGUMENT', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const result = await context.service.submit(
      'undo',
      envelope(documentId, 'op_undo', 0, { target: { operationId: 'nope' } }),
      AGENT,
    )
    assert.equal(result.error?.code, 'INVALID_ARGUMENT')
  })

  it('步骤级撤销在 M2 显式拒绝，不静默降级', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    const result = await context.service.submit(
      'undo',
      envelope(documentId, 'op_undo', 0, { target: { stepId: 'step_1' } }),
      AGENT,
    )
    assert.equal(result.error?.code, 'INVALID_ARGUMENT')
    assert.match(result.error?.message ?? '', /步骤/)
  })
})

describe('命令服务：事件与持久化故障', () => {
  it('提交后发出 document.changed，带版本、区域与来源', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.submit('draw', envelope(documentId, 'op_1', 0, DRAW_RED), AGENT)
    const event = context.events.find((item) => item.type === 'document.changed')
    assert.ok(event)
    if (event?.type === 'document.changed') {
      assert.equal(event.revision, 1)
      assert.equal(event.actor, 'agent')
      assert.equal(event.operationId, 'op_1')
      assert.deepEqual(event.changedBounds, [{ x: 1, y: 1, width: 1, height: 1 }])
    }
  })

  it('日志写入失败：committed=true、ok=false、错误为 STORAGE_WRITE_FAILED', async () => {
    const failing: PersistencePort = {
      saveSnapshot: async () => undefined,
      appendJournal: async () => {
        throw new Error('disk full')
      },
      loadLatest: async () => null,
    }
    const context = harness({ persistence: failing })
    const { documentId } = await openDocument(context)
    const result = await context.service.submit('draw', envelope(documentId, 'op_1', 0, DRAW_RED), AGENT)
    assert.equal(result.ok, false)
    assert.equal(result.committed, true)
    assert.equal(result.error?.code, 'STORAGE_WRITE_FAILED')
    // 内存状态仍前进，重试同一 operationId 会拿到失败结果（避免重复写像素）
    assert.equal(document(context, documentId).revision, 1)
    const replay = await context.service.submit('draw', envelope(documentId, 'op_1', 0, DRAW_RED), AGENT)
    assert.equal(replay.committed, true)
    assert.equal(document(context, documentId).revision, 1)
  })

  it('租约空闲释放会发出 lease.changed（idle-timeout）', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    // Agent 释放，用户接管，Agent 再请求被挡住
    await context.service.leases.release({ documentId, operationId: 'op_rel', baseRevision: 0, actor: AGENT })
    await context.service.leases.acquire({ documentId, operationId: 'op_user', baseRevision: 0, actor: USER })
    const blocked = await context.service.leases.acquire({
      documentId,
      operationId: 'op_agent',
      baseRevision: 0,
      actor: AGENT,
    })
    assert.equal(blocked.granted, false)
    context.clock.advance(61_000)
    const changes = context.service.tick()
    assert.equal(changes.length, 1)
    const event = context.events.find(
      (item) => item.type === 'lease.changed' && item.reason === 'idle-timeout',
    )
    assert.ok(event)
  })

  it('关闭文档后写入返回 DOCUMENT_NOT_FOUND', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.close(documentId)
    const result = await context.service.submit('draw', envelope(documentId, 'op_1', 0, DRAW_RED), AGENT)
    assert.equal(result.error?.code, 'DOCUMENT_NOT_FOUND')
  })
})

describe('命令服务：像素语义抽查', () => {
  it('橡皮只清 alpha，保留 RGB', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.submit('draw', envelope(documentId, 'op_1', 0, DRAW_RED), AGENT)
    await context.service.submit(
      'draw',
      envelope(documentId, 'op_2', 1, { tool: 'eraser', points: [{ x: 1, y: 1 }] }),
      AGENT,
    )
    assert.equal(pixelOf(context, documentId, 1, 1), rgba(255, 0, 0, 0))
  })

  it('replace_colors 按精确颜色替换，不碰其他颜色', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.submit('draw', envelope(documentId, 'op_1', 0, { ...DRAW_RED, points: [{ x: 0, y: 0 }, { x: 3, y: 0 }] }), AGENT)
    await context.service.submit('draw', envelope(documentId, 'op_2', 1, { ...DRAW_RED, color: '#0000ff', points: [{ x: 0, y: 5 }] }), AGENT)
    const replaced = await context.service.submit(
      'replace_colors',
      envelope(documentId, 'op_3', 2, { from: '#ff0000', to: '#00ff00' }),
      AGENT,
    )
    assert.equal(replaced.ok, true)
    assert.equal(pixelOf(context, documentId, 0, 0), rgba(0, 255, 0, 255))
    assert.equal(pixelOf(context, documentId, 0, 5), BLUE)
  })

  it('move_selection 移动像素并返回新选区', async () => {
    const context = harness()
    const { documentId } = await openDocument(context)
    await context.service.submit(
      'draw',
      envelope(documentId, 'op_block', 0, { tool: 'rect', mode: 'fill', points: [{ x: 1, y: 1 }, { x: 2, y: 2 }], color: '#ff0000' }),
      AGENT,
    )
    await context.service.submit(
      'set_selection',
      envelope(documentId, 'op_sel', 1, { bounds: { x: 1, y: 1, width: 2, height: 2 } }),
      AGENT,
    )
    const moved = await context.service.submit(
      'move_selection',
      envelope(documentId, 'op_move', 2, { dx: 3, dy: 2 }),
      AGENT,
    )
    assert.equal(moved.ok, true)
    assert.deepEqual(document(context, documentId).selection.bounds, { x: 4, y: 3, width: 2, height: 2 })
    assert.equal(pixelOf(context, documentId, 1, 1), 0)
    assert.equal(pixelOf(context, documentId, 4, 3), RED)
  })
})
