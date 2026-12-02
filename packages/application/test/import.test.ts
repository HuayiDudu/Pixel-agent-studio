import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { rgba } from '@pas/domain'
import { createDocumentService, type DocumentService } from '@pas/application'
import { AGENT, envelope, fakeClock, sequentialIds } from './helpers.ts'

/**
 * 导入像素（import_pixels）：尺寸/匹配策略、图层语义与撤销。
 * 语义：导入的像素只作为像素存在，不产生任何物体命名。
 */

function rgbaBase64(width: number, height: number, paint: (x: number, y: number) => number): string {
  const bytes = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = paint(x, y)
      const offset = (y * width + x) * 4
      bytes[offset] = (pixel >>> 24) & 0xff
      bytes[offset + 1] = (pixel >>> 16) & 0xff
      bytes[offset + 2] = (pixel >>> 8) & 0xff
      bytes[offset + 3] = pixel & 0xff
    }
  }
  return bytes.toString('base64')
}

const RED = rgba(255, 0, 0, 255)
const BLUE = rgba(0, 0, 255, 255)

interface Harness {
  readonly service: DocumentService
  readonly documentId: string
}

async function harness(width = 4, height = 4): Promise<Harness> {
  const service = createDocumentService({ clock: fakeClock(), ids: sequentialIds() })
  const created = await service.create({ operationId: 'op_create', width, height, actor: AGENT })
  const acquired = await service.leases.acquire({
    documentId: created.documentId,
    operationId: 'op_acq',
    baseRevision: 0,
    actor: AGENT,
  })
  assert.equal(acquired.granted, true)
  return { service, documentId: created.documentId }
}

describe('导入像素', () => {
  it('作为新图层导入，成为活动图层', async () => {
    const context = await harness()
    const result = await context.service.submit(
      'import_pixels',
      envelope(context.documentId, 'op_import', 0, {
        pixels: rgbaBase64(4, 4, (x, y) => (x === 1 && y === 1 ? RED : 0)),
        width: 4,
        height: 4,
        fit: 'error',
        asNewLayer: true,
        name: 'stamp',
      }),
      AGENT,
    )
    assert.equal(result.ok, true)
    const document = context.service.session(context.documentId).document
    assert.equal(document.layers.length, 2)
    assert.equal(document.layers[1]?.name, 'stamp')
    assert.equal(document.activeLayerId, document.layers[1]?.id)
    assert.equal(document.layers[1]?.pixels[1 * 4 + 1], RED)
  })

  it('尺寸不一致且 fit=error 时拒绝，不留下半层数据', async () => {
    const context = await harness()
    const before = context.service.session(context.documentId).document.layers.length
    const result = await context.service.submit(
      'import_pixels',
      envelope(context.documentId, 'op_import', 0, {
        pixels: rgbaBase64(2, 2, () => RED),
        width: 2,
        height: 2,
        fit: 'error',
        asNewLayer: true,
      }),
      AGENT,
    )
    assert.equal(result.ok, false)
    assert.equal(result.error?.code, 'INVALID_ARGUMENT')
    assert.equal(context.service.session(context.documentId).document.layers.length, before)
  })

  it('fit=crop 时按左上角裁剪', async () => {
    const context = await harness(2, 2)
    const result = await context.service.submit(
      'import_pixels',
      envelope(context.documentId, 'op_import', 0, {
        pixels: rgbaBase64(4, 4, (x, y) => (x < 2 && y < 2 ? BLUE : RED)),
        width: 4,
        height: 4,
        fit: 'crop',
        asNewLayer: true,
      }),
      AGENT,
    )
    assert.equal(result.ok, true)
    const layer = context.service.session(context.documentId).document.layers[1]!
    assert.equal(layer.pixels[0], BLUE)
    assert.equal(layer.pixels[3], BLUE)
  })

  it('fit=scale-nearest 只接受整数倍', async () => {
    const context = await harness(4, 4)
    const result = await context.service.submit(
      'import_pixels',
      envelope(context.documentId, 'op_import', 0, {
        pixels: rgbaBase64(2, 2, () => RED),
        width: 2,
        height: 2,
        fit: 'scale-nearest',
        asNewLayer: true,
      }),
      AGENT,
    )
    assert.equal(result.ok, true)
    const layer = context.service.session(context.documentId).document.layers[1]!
    assert.equal(layer.pixels.length, 16)
    assert.equal(layer.pixels.every((value) => value === RED), true)

    const bad = await context.service.submit(
      'import_pixels',
      envelope(context.documentId, 'op_import2', 1, {
        pixels: rgbaBase64(3, 3, () => RED),
        width: 3,
        height: 3,
        fit: 'scale-nearest',
        asNewLayer: true,
      }),
      AGENT,
    )
    assert.equal(bad.error?.code, 'INVALID_ARGUMENT')
  })

  it('导入到当前图层会整体替换像素', async () => {
    const context = await harness()
    const document = context.service.session(context.documentId).document
    const layerId = document.layers[0]!.id
    const result = await context.service.submit(
      'import_pixels',
      envelope(context.documentId, 'op_import', 0, {
        pixels: rgbaBase64(4, 4, () => BLUE),
        width: 4,
        height: 4,
        fit: 'error',
        asNewLayer: false,
        layerId,
      }),
      AGENT,
    )
    assert.equal(result.ok, true)
    const updated = context.service.session(context.documentId).document
    assert.equal(updated.layers.length, 1)
    assert.equal(updated.layers[0]!.pixels.every((value) => value === BLUE), true)
  })

  it('撤销导入会移除新增图层', async () => {
    const context = await harness()
    await context.service.submit(
      'import_pixels',
      envelope(context.documentId, 'op_import', 0, {
        pixels: rgbaBase64(4, 4, () => RED),
        width: 4,
        height: 4,
        fit: 'error',
        asNewLayer: true,
      }),
      AGENT,
    )
    const undo = await context.service.submit(
      'undo',
      envelope(context.documentId, 'op_undo', 1, { target: { operationId: 'op_import' } }),
      AGENT,
    )
    assert.equal(undo.ok, true)
    assert.equal(context.service.session(context.documentId).document.layers.length, 1)
  })
})
