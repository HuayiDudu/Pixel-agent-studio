import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { DomainError, rgba, type DocumentState } from '@pas/domain'
import { compositeLayers, hashPixels } from '@pas/kernel'
import { createDocumentService, type ApplicationEvent, type DocumentService } from '@pas/application'
import {
  FilePersistence,
  decodeDocument,
  decodePixels,
  encodeDocument,
  encodePixels,
  recoverProject,
} from '@pas/persistence'
import { AGENT, envelope, fakeClock, sequentialIds } from '../../application/test/helpers.ts'

/**
 * A1 适配器验收：写入原子性、快照往返、日志重放与恢复失败路径（AC-11 / AC-12）。
 */

let workspace: string

beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'pas-persistence-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

function persistence(projectId = 'project_1'): FilePersistence {
  return new FilePersistence({ root: workspace, projectId, fsync: false })
}

function hashDocument(document: DocumentState): string {
  return hashPixels(document.width, document.height, compositeLayers(document.layers, document.width, document.height))
}

interface Harness {
  readonly service: DocumentService
  readonly store: FilePersistence
  readonly events: ApplicationEvent[]
  readonly documentId: string
}

async function harness(): Promise<Harness> {
  const store = persistence()
  const events: ApplicationEvent[] = []
  const service = createDocumentService({
    clock: fakeClock(),
    ids: sequentialIds(),
    persistence: store,
    events: { publish: (event) => events.push(event) },
  })
  const created = await service.create({ operationId: 'op_create', width: 8, height: 8, actor: AGENT })
  const acquired = await service.leases.acquire({
    documentId: created.documentId,
    operationId: 'op_acquire',
    baseRevision: created.revision,
    actor: AGENT,
  })
  assert.equal(acquired.granted, true)
  return { service, store, events, documentId: created.documentId }
}

describe('像素编解码', () => {
  it('RGBA 字节序往返，不受平台字节序影响', () => {
    const pixels = new Uint32Array([rgba(1, 2, 3, 4), rgba(255, 0, 128, 255), 0])
    const encoded = encodePixels(pixels)
    const decoded = decodePixels(encoded, pixels.length)
    assert.deepEqual([...decoded], [...pixels])
  })

  it('长度不符时抛 RECOVERY_REQUIRED', () => {
    assert.throws(() => decodePixels(encodePixels(new Uint32Array(3)), 4), DomainError)
  })

  it('文档编码保留图层顺序、调色板与选区', () => {
    const store = persistence()
    const service = createDocumentService({
      clock: fakeClock(),
      ids: sequentialIds(),
      persistence: store,
    })
    void store
    return service
      .create({ operationId: 'op', width: 4, height: 4, actor: AGENT })
      .then((created) => {
        const document = service.session(created.documentId).document
        const decoded = decodeDocument(encodeDocument(document))
        assert.equal(decoded.layers.length, 1)
        assert.equal(decoded.activeLayerId, document.activeLayerId)
        assert.equal(decoded.palette.entries.length, document.palette.entries.length)
        assert.deepEqual(decoded.selection.bounds, document.selection.bounds)
      })
  })
})

describe('快照写入与读取', () => {
  it('写入快照后 loadLatest 返回同一文档与版本', async () => {
    const context = await harness()
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_1', 0, { tool: 'brush', points: [{ x: 2, y: 2 }], color: '#ff0000' }),
      AGENT,
    )
    const live = context.service.session(context.documentId).document
    await context.service.save(context.documentId)
    const loaded = await context.store.loadLatest('project_1')
    assert.ok(loaded)
    assert.equal(loaded.revision, live.revision)
    assert.equal(hashDocument(loaded.document), hashDocument(live))
  })

  it('没有项目时 loadLatest 返回 null', async () => {
    const store = persistence('missing')
    assert.equal(await store.loadLatest('missing'), null)
  })

  it('写入过程不留下临时文件', async () => {
    const context = await harness()
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_1', 0, { tool: 'brush', points: [{ x: 0, y: 0 }], color: '#ff0000' }),
      AGENT,
    )
    await context.service.save(context.documentId)
    const files = await readdir(path.join(workspace, 'project_1', 'snapshots'))
    assert.equal(files.some((file) => file.includes('.tmp-')), false)
    assert.ok(files.length >= 1)
  })

  it('只保留最近 N 份快照', async () => {
    const store = persistence()
    const service = createDocumentService({ clock: fakeClock(), ids: sequentialIds(), persistence: store })
    const created = await service.create({ operationId: 'op', width: 2, height: 2, actor: AGENT })
    for (let i = 0; i < 8; i += 1) {
      await service.leases.acquire({
        documentId: created.documentId,
        operationId: `op_acq_${i}`,
        baseRevision: i,
        actor: AGENT,
      })
      await service.submit(
        'draw',
        envelope(created.documentId, `op_draw_${i}`, i, {
          tool: 'brush',
          points: [{ x: i % 2, y: 0 }],
          color: '#ff0000',
        }),
        AGENT,
      )
      await service.save(created.documentId)
    }
    const files = await readdir(path.join(workspace, 'project_1', 'snapshots'))
    assert.ok(files.length <= 5, `保留份数应 ≤ 5，实际 ${files.length}`)
  })

  it('保存后清理已被快照覆盖的日志，恢复仍然一致', async () => {
    const context = await harness()
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_1', 0, { tool: 'brush', points: [{ x: 0, y: 0 }], color: '#ff0000' }),
      AGENT,
    )
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_2', 1, { tool: 'brush', points: [{ x: 1, y: 0 }], color: '#00ff00' }),
      AGENT,
    )
    assert.equal(await context.store.journalSize(), 2)
    await context.service.save(context.documentId)
    assert.equal(await context.store.journalSize(), 0, '快照覆盖到的日志应被清理')

    // 之后再来一条命令：只有它需要重放
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_3', 2, { tool: 'brush', points: [{ x: 2, y: 0 }], color: '#0000ff' }),
      AGENT,
    )
    const live = context.service.session(context.documentId).document
    const recovered = await recoverProject(context.store)
    assert.equal(recovered.replayedEntries, 1)
    assert.equal(recovered.revision, live.revision)
    assert.equal(hashDocument(recovered.document), hashDocument(live))
  })
})

describe('崩溃恢复：日志重放', () => {
  it('快照之后提交的像素命令可被重放回同一哈希', async () => {
    const context = await harness()
    // 先存一份快照（revision 0），之后的命令只进日志
    await context.service.save(context.documentId)
    const commands = [
      { tool: 'brush', points: [{ x: 0, y: 0 }, { x: 7, y: 0 }], color: '#ff0000' },
      { tool: 'rect', mode: 'fill', points: [{ x: 2, y: 2 }, { x: 4, y: 4 }], color: '#00ff00' },
      { tool: 'ellipse', mode: 'stroke', points: [{ x: 1, y: 5 }, { x: 6, y: 7 }], color: '#0000ff' },
    ]
    for (const [index, payload] of commands.entries()) {
      const result = await context.service.submit(
        'draw',
        envelope(context.documentId, `op_${index}`, index, payload),
        AGENT,
      )
      assert.equal(result.ok, true)
    }
    const live = context.service.session(context.documentId).document
    const recovered = await recoverProject(context.store)
    assert.equal(recovered.revision, live.revision)
    assert.equal(recovered.replayedEntries, commands.length)
    assert.equal(hashDocument(recovered.document), hashDocument(live))
  })

  it('结构命令（新增图层）也能通过完整文档重放还原', async () => {
    const context = await harness()
    await context.service.save(context.documentId)
    await context.service.submit(
      'manage_layers',
      envelope(context.documentId, 'op_add', 0, { action: 'add', name: 'Ink' }),
      AGENT,
    )
    await context.service.submit(
      'set_selection',
      envelope(context.documentId, 'op_sel', 1, { bounds: { x: 1, y: 1, width: 2, height: 2 } }),
      AGENT,
    )
    const live = context.service.session(context.documentId).document
    const recovered = await recoverProject(context.store)
    assert.equal(recovered.document.layers.length, live.layers.length)
    assert.equal(recovered.document.layers[1]?.name, 'Ink')
    assert.deepEqual(recovered.document.selection.bounds, live.selection.bounds)
    assert.equal(hashDocument(recovered.document), hashDocument(live))
  })

  it('撤销过的命令按日志重放后与内存一致', async () => {
    const context = await harness()
    await context.service.save(context.documentId)
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_draw', 0, { tool: 'brush', points: [{ x: 3, y: 3 }], color: '#ff0000' }),
      AGENT,
    )
    await context.service.submit(
      'undo',
      envelope(context.documentId, 'op_undo', 1, { target: { operationId: 'op_draw' } }),
      AGENT,
    )
    const live = context.service.session(context.documentId).document
    const recovered = await recoverProject(context.store)
    assert.equal(recovered.revision, live.revision)
    assert.equal(hashDocument(recovered.document), hashDocument(live))
  })

  it('版本不连续时抛 RECOVERY_REQUIRED，而不是猜测修复', async () => {
    const context = await harness()
    await context.service.save(context.documentId)
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_1', 0, { tool: 'brush', points: [{ x: 0, y: 0 }], color: '#ff0000' }),
      AGENT,
    )
    // 手工删除中间日志：模拟日志空洞
    const journalDir = path.join(workspace, 'project_1', 'journal')
    const files = (await readdir(journalDir)).sort()
    await rm(path.join(journalDir, files[0]!), { force: true })
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_2', 1, { tool: 'brush', points: [{ x: 1, y: 0 }], color: '#00ff00' }),
      AGENT,
    )
    await assert.rejects(recoverProject(context.store), (error: unknown) => {
      return error instanceof DomainError && error.code === 'RECOVERY_REQUIRED'
    })
  })

  it('快照文件损坏时抛 RECOVERY_REQUIRED', async () => {
    const context = await harness()
    await context.service.save(context.documentId)
    const snapshotDir = path.join(workspace, 'project_1', 'snapshots')
    const [file] = await readdir(snapshotDir)
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path.join(snapshotDir, file!), '{ not json', 'utf8')
    await assert.rejects(recoverProject(context.store), (error: unknown) => {
      return error instanceof DomainError && error.code === 'RECOVERY_REQUIRED'
    })
  })

  it('没有快照时抛 RECOVERY_REQUIRED', async () => {
    const store = persistence('empty-project')
    await assert.rejects(recoverProject(store), (error: unknown) => {
      return error instanceof DomainError && error.code === 'RECOVERY_REQUIRED'
    })
  })

  it('日志引用了不存在的图层时抛 RECOVERY_REQUIRED', async () => {
    const context = await harness()
    await context.service.save(context.documentId)
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_1', 0, { tool: 'brush', points: [{ x: 0, y: 0 }], color: '#ff0000' }),
      AGENT,
    )
    // 篡改日志：把区域写入指向一个不存在的图层
    const journalDir = path.join(workspace, 'project_1', 'journal')
    const files = await readdir(journalDir)
    const { readFile, writeFile } = await import('node:fs/promises')
    const target = path.join(journalDir, files[0]!)
    const entry = JSON.parse(await readFile(target, 'utf8')) as Record<string, unknown>
    const change = entry.change as { kind: string; regions: Array<{ layerId: string }> }
    change.regions[0]!.layerId = 'layer_ghost'
    await writeFile(target, JSON.stringify(entry), 'utf8')
    await assert.rejects(recoverProject(context.store), /不存在的图层/)
  })
})

describe('保存失败路径', () => {
  it('磁盘错误返回 STORAGE_WRITE_FAILED，而不是 INTERNAL_ERROR', async () => {
    const failing = createDocumentService({
      clock: fakeClock(),
      ids: sequentialIds(),
      persistence: {
        saveSnapshot: async () => {
          throw new Error('EACCES: permission denied')
        },
        appendJournal: async () => undefined,
        loadLatest: async () => null,
      },
    })
    const created = await failing.create({ operationId: 'op', width: 2, height: 2, actor: AGENT })
    await assert.rejects(failing.save(created.documentId), (error: unknown) => {
      return error instanceof DomainError && error.code === 'STORAGE_WRITE_FAILED'
    })
  })
})
