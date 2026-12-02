import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { compositeLayers, hashPixels } from '@pas/kernel'
import { decodePng } from '@pas/projection'
import { TOOL_NAMES } from '@pas/protocol'
import { createDocumentService, type DocumentService } from '@pas/application'
import { createPasMcpServer, type McpServerOptions } from '@pas/mcp-server'
import { fakeClock, sequentialIds } from '../../application/test/helpers.ts'

/**
 * L1 契约测试：用真实的 MCP 客户端走一遍 tools/list 与 tools/call。
 * 目的不是测 SDK，而是证明"我们的工具面确实能被普通 MCP 客户端驱动"。
 */

interface Harness {
  readonly service: DocumentService
  readonly client: Client
  close(): Promise<void>
}

async function createHarness(options: McpServerOptions = {}): Promise<Harness> {
  const service = createDocumentService({ clock: fakeClock(), ids: sequentialIds() })
  const { server } = createPasMcpServer(service, { actorId: 'test-agent', ...options })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  const client = new Client({ name: 'pas-test-client', version: '0.0.0' })
  await client.connect(clientTransport)
  return {
    service,
    client,
    async close() {
      await client.close()
      await server.close()
    },
  }
}

type ToolResult = {
  readonly content: readonly { type: string; text?: string; data?: string; mimeType?: string }[]
  readonly structuredContent?: Record<string, unknown>
  readonly isError?: boolean
}

function structured(result: ToolResult): Record<string, unknown> {
  assert.ok(result.structuredContent, '缺少 structuredContent')
  return result.structuredContent as Record<string, unknown>
}

/** 失败结果不带 structuredContent（outputSchema 是 strict 的），错误码在文本块里。 */
function errorCode(result: ToolResult): string {
  const text = result.content.find((block) => block.type === 'text')?.text ?? '{}'
  const parsed = JSON.parse(text) as { code?: string; error?: { code?: string } }
  return parsed.code ?? parsed.error?.code ?? ''
}

describe('MCP 工具面', () => {
  let harness: Harness

  before(async () => {
    harness = await createHarness()
  })

  after(async () => {
    await harness.close()
  })

  it('tools/list 暴露 21 个工具，Schema 来自冻结快照', async () => {
    const listed = await harness.client.listTools()
    assert.equal(listed.tools.length, TOOL_NAMES.length)
    assert.equal(listed.tools.length, 21)
    assert.deepEqual(
      listed.tools.map((tool) => tool.name).sort(),
      [...TOOL_NAMES].sort(),
    )
    const draw = listed.tools.find((tool) => tool.name === 'draw')
    assert.ok(draw)
    const input = draw!.inputSchema as { type?: string; properties?: Record<string, unknown> }
    assert.equal(input.type, 'object')
    assert.ok(input.properties?.documentId)
    assert.ok(input.properties?.points)
  })

  it('get_capabilities 返回协议版本与限制', async () => {
    const result = (await harness.client.callTool({ name: 'get_capabilities', arguments: {} })) as ToolResult
    const payload = structured(result)
    assert.equal(payload.protocolVersion, '1.0.0')
    assert.equal((payload.visual as { mode?: string }).mode, 'image+structure')
    assert.equal((payload.limits as { maxDocumentSize?: number }).maxDocumentSize, 512)
  })

  it('export_png 必须带目录，并把目录原样交给组合根钩子', async () => {
    const calls: { documentId: string; revision: number; directory: string }[] = []
    const withHooks = await createHarness({
      hooks: {
        writeExport: async (documentId, revision, _png, directory) => {
          calls.push({ documentId, revision, directory })
          return { file: `${directory}/out.png` }
        },
      },
    })
    try {
      const created = structured(
        (await withHooks.client.callTool({
          name: 'create_document',
          arguments: { operationId: 'op_create_export', width: 8, height: 8 },
        })) as ToolResult,
      )
      const documentId = String(created.documentId)

      const missing = (await withHooks.client.callTool({
        name: 'export_png',
        arguments: { documentId },
      })) as ToolResult
      assert.equal(missing.isError, true, '缺少 directory 应当被 Schema 拒绝')

      const exported = (await withHooks.client.callTool({
        name: 'export_png',
        arguments: { documentId, directory: '/tmp/pas-out' },
      })) as ToolResult
      assert.equal(exported.isError, undefined)
      const payload = structured(exported)
      assert.deepEqual(Object.keys(payload).sort(), ['bytes', 'documentId', 'resourceUri', 'revision'])
      assert.equal(payload.documentId, documentId)
      assert.equal(payload.revision, 0)
      assert.ok(Number(payload.bytes) > 0)
      assert.equal(calls.length, 1)
      assert.equal(calls[0]?.directory, '/tmp/pas-out')
      assert.equal(calls[0]?.documentId, documentId)
    } finally {
      await withHooks.close()
    }
  })

  it('创建文档后没有编辑权时写入被拒绝', async () => {
    const created = structured(
      (await harness.client.callTool({
        name: 'create_document',
        arguments: { operationId: 'op_create', width: 8, height: 8 },
      })) as ToolResult,
    )
    const documentId = String(created.documentId)
    const draw = (await harness.client.callTool({
      name: 'draw',
      arguments: {
        documentId,
        operationId: 'op_1',
        baseRevision: 0,
        tool: 'brush',
        points: [{ x: 1, y: 1 }],
        color: '#ff0000',
      },
    })) as ToolResult
    assert.equal(draw.isError, true)
    assert.equal(errorCode(draw), 'LEASE_HELD')
  })

  it('获取编辑权后可以绘制、观察、导出', async () => {
    const created = structured(
      (await harness.client.callTool({
        name: 'create_document',
        arguments: { operationId: 'op_create2', width: 8, height: 8 },
      })) as ToolResult,
    )
    const documentId = String(created.documentId)

    const acquired = (await harness.client.callTool({
      name: 'acquire_edit_control',
      arguments: { documentId, operationId: 'op_acq', baseRevision: 0 },
    })) as ToolResult
    assert.equal(acquired.isError, undefined)
    assert.equal(structured(acquired).granted, true)

    const drawn = (await harness.client.callTool({
      name: 'draw',
      arguments: {
        documentId,
        operationId: 'op_line',
        baseRevision: 0,
        tool: 'line',
        points: [{ x: 0, y: 0 }, { x: 7, y: 0 }],
        color: '#ff0000',
      },
    })) as ToolResult
    assert.notEqual(drawn.isError, true)
    assert.equal(structured(drawn).revision, 1)

    const observed = (await harness.client.callTool({
      name: 'get_observation',
      arguments: { documentId, scales: [1] },
    })) as ToolResult
    const payload = structured(observed)
    assert.equal(payload.revision, 1)
    const tree = payload.tree as { roots: string[]; nodes: unknown[] }
    assert.deepEqual(tree.roots, ['editor', 'scene'])
    const views = payload.views as { scale: number; bytes: number; resourceUri: string }[]
    assert.equal(views.length, 1)
    assert.ok(views[0]!.bytes > 0)

    const imageBlock = observed.content.find((block) => block.type === 'image')
    assert.ok(imageBlock?.data, '应内联 PNG 内容块')
    const image = decodePng(Buffer.from(imageBlock!.data!, 'base64'))
    assert.equal(image.width, 8)
    const document = harness.service.session(documentId).document
    assert.equal(
      hashPixels(8, 8, image.pixels),
      hashPixels(8, 8, compositeLayers(document.layers, 8, 8)),
    )
    // 图像内容块与 views 数量一致
    assert.equal(observed.content.filter((block) => block.type === 'image').length, 1)

    const exported = (await harness.client.callTool({
      name: 'export_png',
      arguments: { documentId, directory: 'out-dir' },
    })) as ToolResult
    const exportedPayload = structured(exported)
    assert.match(String(exportedPayload.resourceUri), /^pixel-art:\/\/documents\//)
    assert.ok(Number(exportedPayload.bytes) > 0)

    const resource = await harness.client.readResource({ uri: String(exportedPayload.resourceUri) })
    const blob = (resource.contents[0] as { blob?: string }).blob
    assert.ok(blob)
    const fromResource = decodePng(Buffer.from(blob!, 'base64'))
    assert.equal(fromResource.width, 8)
  })

  it('导出的资源可以再导入为新图层', async () => {
    const created = structured(
      (await harness.client.callTool({
        name: 'create_document',
        arguments: { operationId: 'op_create_import', width: 8, height: 8 },
      })) as ToolResult,
    )
    const documentId = String(created.documentId)
    await harness.client.callTool({
      name: 'acquire_edit_control',
      arguments: { documentId, operationId: 'op_acq_import', baseRevision: 0 },
    })
    await harness.client.callTool({
      name: 'draw',
      arguments: {
        documentId,
        operationId: 'op_draw_import',
        baseRevision: 0,
        tool: 'rect',
        mode: 'fill',
        points: [{ x: 2, y: 2 }, { x: 5, y: 5 }],
        color: '#00ff00',
      },
    })
    const exported = structured(
      (await harness.client.callTool({
        name: 'export_png',
        arguments: { documentId, directory: 'out-dir' },
      })) as ToolResult,
    )
    const imported = (await harness.client.callTool({
      name: 'import_png',
      arguments: {
        documentId,
        operationId: 'op_import',
        baseRevision: 1,
        resourceUri: String(exported.resourceUri),
        asNewLayer: true,
      },
    })) as ToolResult
    assert.equal(imported.isError, undefined)
    assert.equal(structured(imported).revision, 2)
    const document = harness.service.session(documentId).document
    assert.equal(document.layers.length, 2)
    assert.equal(document.layers[1]?.name, 'Imported')
  })

  it('get_events 返回按 seq 递增的事件', async () => {
    const created = structured(
      (await harness.client.callTool({
        name: 'create_document',
        arguments: { operationId: 'op_create3', width: 4, height: 4 },
      })) as ToolResult,
    )
    const documentId = String(created.documentId)
    await harness.client.callTool({
      name: 'acquire_edit_control',
      arguments: { documentId, operationId: 'op_acq3', baseRevision: 0 },
    })
    await harness.client.callTool({
      name: 'draw',
      arguments: {
        documentId,
        operationId: 'op_draw3',
        baseRevision: 0,
        tool: 'brush',
        points: [{ x: 0, y: 0 }],
        color: '#00ff00',
      },
    })
    const events = (await harness.client.callTool({
      name: 'get_events',
      arguments: { documentId, afterSeq: 0 },
    })) as ToolResult
    const payload = structured(events)
    const list = payload.events as { seq: number; type: string }[]
    assert.ok(list.length >= 2)
    for (let i = 1; i < list.length; i += 1) {
      assert.ok(list[i]!.seq > list[i - 1]!.seq, 'seq 必须严格递增')
    }
    assert.ok(list.some((event) => event.type === 'document.changed'))
  })

  it('参数非法返回 INVALID_ARGUMENT 而不是崩溃', async () => {
    const result = (await harness.client.callTool({
      name: 'get_observation',
      arguments: { documentId: 'doc_missing', scales: [3] },
    })) as ToolResult
    assert.equal(result.isError, true)
    assert.equal(errorCode(result), 'INVALID_ARGUMENT')
  })

  it('过期 baseRevision 返回 REVISION_CONFLICT', async () => {
    const created = structured(
      (await harness.client.callTool({
        name: 'create_document',
        arguments: { operationId: 'op_create4', width: 4, height: 4 },
      })) as ToolResult,
    )
    const documentId = String(created.documentId)
    await harness.client.callTool({
      name: 'acquire_edit_control',
      arguments: { documentId, operationId: 'op_acq4', baseRevision: 0 },
    })
    await harness.client.callTool({
      name: 'draw',
      arguments: {
        documentId,
        operationId: 'op_a',
        baseRevision: 0,
        tool: 'brush',
        points: [{ x: 0, y: 0 }],
        color: '#ff0000',
      },
    })
    const stale = (await harness.client.callTool({
      name: 'draw',
      arguments: {
        documentId,
        operationId: 'op_b',
        baseRevision: 0,
        tool: 'brush',
        points: [{ x: 1, y: 1 }],
        color: '#ff0000',
      },
    })) as ToolResult
    assert.equal(stale.isError, true)
    assert.equal(errorCode(stale), 'REVISION_CONFLICT')
  })

  it('计划与撤销可以通过工具面驱动', async () => {
    const created = structured(
      (await harness.client.callTool({
        name: 'create_document',
        arguments: { operationId: 'op_create5', width: 4, height: 4 },
      })) as ToolResult,
    )
    const documentId = String(created.documentId)
    await harness.client.callTool({
      name: 'acquire_edit_control',
      arguments: { documentId, operationId: 'op_acq5', baseRevision: 0 },
    })
    const plan = (await harness.client.callTool({
      name: 'update_plan',
      arguments: {
        documentId,
        operationId: 'op_plan',
        baseRevision: 0,
        planId: 'plan_1',
        goal: '画一个点',
        steps: [{ id: 's1', title: '落笔' }],
        currentStepId: 's1',
      },
    })) as ToolResult
    assert.notEqual(plan.isError, true)

    await harness.client.callTool({
      name: 'draw',
      arguments: {
        documentId,
        operationId: 'op_point',
        baseRevision: 0,
        tool: 'brush',
        points: [{ x: 2, y: 2 }],
        color: '#0000ff',
      },
    })
    const undo = (await harness.client.callTool({
      name: 'undo',
      arguments: { documentId, operationId: 'op_undo', baseRevision: 1, target: { stepId: 's1' } },
    })) as ToolResult
    assert.notEqual(undo.isError, true)
    assert.equal(structured(undo).revision, 2)
    const document = harness.service.session(documentId).document
    assert.equal(document.layers[0]!.pixels[2 * 4 + 2], 0)
  })
})
