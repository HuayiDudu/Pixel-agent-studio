import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { describe, it } from 'node:test'
import { DomainError, createDocument } from '@pas/domain'
import {
  ERROR_CODES,
  PROTOCOL_VERSION,
  TOOLS,
  TOOL_NAMES,
  assertUniqueToolNames,
  buildToolJsonSchemas,
  commandResultSchema,
  getTool,
  isResourceUri,
  machineError,
  normalizeError,
  viewResourceUri,
  writeTools,
} from '@pas/protocol'
import { z } from 'zod'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SNAPSHOT_PATH = path.join(HERE, '__snapshots__', 'tools.v1.json')

const EXPECTED_TOOL_NAMES = [
  'get_capabilities',
  'create_document',
  'close_document',
  'get_observation',
  'get_events',
  'acquire_edit_control',
  'release_edit_control',
  'update_plan',
  'cancel_task',
  'draw',
  'fill_region',
  'set_selection',
  'move_selection',
  'manage_layers',
  'manage_palette',
  'replace_colors',
  'manage_semantic_nodes',
  'undo',
  'redo',
  'import_png',
  'export_png',
]

describe('工具目录', () => {
  it('工具名唯一且与首版契约一致', () => {
    assertUniqueToolNames()
    assert.deepEqual([...TOOL_NAMES], EXPECTED_TOOL_NAMES)
  })

  it('每个工具都有标题与说明', () => {
    for (const tool of TOOLS) {
      assert.ok(tool.title.length > 0, `${tool.name} 缺少标题`)
      assert.ok(tool.description.length >= 10, `${tool.name} 的说明太短`)
    }
  })

  it('写工具必须携带公共信封字段', () => {
    for (const tool of writeTools()) {
      if (tool.name === 'create_document') {
        const shape = (tool.input as z.ZodObject<z.ZodRawShape>).shape
        assert.ok(shape.operationId, 'create_document 需要 operationId 做幂等')
        assert.equal(shape.baseRevision, undefined, '新建文档没有 baseRevision')
        continue
      }
      const shape = (tool.input as z.ZodObject<z.ZodRawShape>).shape
      for (const field of ['documentId', 'operationId', 'baseRevision']) {
        assert.ok(shape[field], `${tool.name} 缺少 ${field}`)
      }
    }
  })

  it('getTool 按名字查找', () => {
    assert.equal(getTool('draw')?.kind, 'write')
    assert.equal(getTool('get_observation')?.kind, 'read')
    assert.equal(getTool('nope'), undefined)
  })
})

describe('JSON Schema 快照', () => {
  it('与已评审快照一致（更新用 pnpm test:snapshot）', () => {
    const schemas = buildToolJsonSchemas()
    const serialized = `${JSON.stringify(
      { protocolVersion: PROTOCOL_VERSION, tools: schemas },
      null,
      2,
    )}\n`
    if (process.env.PAS_UPDATE_SNAPSHOTS === '1') {
      mkdirSync(path.dirname(SNAPSHOT_PATH), { recursive: true })
      writeFileSync(SNAPSHOT_PATH, serialized, 'utf8')
      return
    }
    assert.ok(existsSync(SNAPSHOT_PATH), '缺少工具 Schema 快照，先运行 pnpm test:snapshot')
    const committed = readFileSync(SNAPSHOT_PATH, 'utf8')
    assert.equal(serialized, committed, '工具 Schema 已漂移：确认变更后运行 pnpm test:snapshot')
  })

  it('每个工具都有可 JSON 化的 inputSchema 与 outputSchema', () => {
    for (const schema of buildToolJsonSchemas()) {
      assert.equal(typeof schema.inputSchema, 'object')
      assert.equal(typeof schema.outputSchema, 'object')
      assert.ok(!('$schema' in schema.inputSchema))
    }
  })
})

describe('协议常量与错误语义', () => {
  it('协议版本与限制', () => {
    assert.match(PROTOCOL_VERSION, /^\d+\.\d+\.\d+$/)
  })

  it('错误码集合稳定为 14 个', () => {
    assert.equal(ERROR_CODES.length, 14)
    assert.ok(ERROR_CODES.includes('REVISION_CONFLICT'))
    assert.ok(ERROR_CODES.includes('VISUAL_UNSUPPORTED'))
  })

  it('领域错误按原码转换', () => {
    const error = normalizeError(new DomainError('LIMIT_EXCEEDED', '太大'))
    assert.equal(error.code, 'LIMIT_EXCEEDED')
    assert.equal(error.retryable, false)
  })

  it('zod 校验失败转 INVALID_ARGUMENT 并带 issues', () => {
    const schema = z.object({ width: z.number().int().positive() })
    const parsed = schema.safeParse({ width: -1 })
    assert.equal(parsed.success, false)
    const error = normalizeError(parsed.error)
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.ok(Array.isArray(error.details?.issues))
  })

  it('普通异常转 INTERNAL_ERROR', () => {
    assert.equal(normalizeError(new Error('boom')).code, 'INTERNAL_ERROR')
    assert.equal(normalizeError('string').code, 'INTERNAL_ERROR')
  })

  it('已是 MachineError 时原样透传，不降级成 INTERNAL_ERROR', () => {
    const lease = machineError('LEASE_HELD', '用户正在编辑', { holder: 'user', retryAfterMs: 1200 })
    const error = normalizeError(lease)
    assert.equal(error.code, 'LEASE_HELD')
    assert.equal(error.retryable, true)
    assert.equal(error.details?.holder, 'user')
  })
})

describe('错误归属：协议层不做容量判断', () => {
  it('超出画布上限时 Schema 放行，由领域层返回 LIMIT_EXCEEDED', () => {
    const tool = getTool('create_document')
    assert.ok(tool)
    const parsed = tool.input.safeParse({ operationId: 'op_1', width: 513, height: 513 })
    assert.equal(parsed.success, true, '容量判断不属于协议层')
    assert.throws(
      () => createDocument({ id: 'doc_x', width: 513, height: 513 }),
      (error: unknown) =>
        error instanceof DomainError && error.code === 'LIMIT_EXCEEDED',
    )
  })

  it('笔尖尺寸超限不由 Schema 拦截（交给内核/应用层判定）', () => {
    const tool = getTool('draw')
    assert.ok(tool)
    const parsed = tool.input.safeParse({
      documentId: 'doc_1',
      operationId: 'op_1',
      baseRevision: 0,
      tool: 'brush',
      points: [{ x: 0, y: 0 }],
      color: '#fff',
      size: 99,
    })
    assert.equal(parsed.success, true)
  })
})

describe('撤销目标：只接受 operationId 或 stepId', () => {
  const base = { documentId: 'doc_1', operationId: 'op_undo', baseRevision: 3 }

  it('按命令撤销', () => {
    const tool = getTool('undo')
    assert.ok(tool)
    assert.equal(tool.input.safeParse({ ...base, target: { operationId: 'op_0042' } }).success, true)
  })

  it('按计划步骤撤销', () => {
    const tool = getTool('undo')
    assert.ok(tool)
    assert.equal(tool.input.safeParse({ ...base, target: { stepId: 's2' } }).success, true)
  })

  it('同时给两者或都不给都被拒绝', () => {
    const tool = getTool('redo')
    assert.ok(tool)
    assert.equal(
      tool.input.safeParse({ ...base, target: { operationId: 'op_1', stepId: 's1' } }).success,
      false,
    )
    assert.equal(tool.input.safeParse({ ...base, target: {} }).success, false)
    assert.equal(tool.input.safeParse(base).success, false)
  })

  it('内核层的 kind/id 组合不出现在 wire format 里', () => {
    const tool = getTool('undo')
    assert.ok(tool)
    const shape = (tool.input as z.ZodObject<z.ZodRawShape>).shape
    assert.equal(shape.targetKind, undefined)
    assert.equal(shape.targetId, undefined)
    assert.ok(shape.target)
  })
})

describe('draw 的选区语义只有 replace', () => {
  it('Schema 不再接受 selectionMode（避免接受参数却静默不生效）', () => {
    const tool = getTool('draw')
    assert.ok(tool)
    const parsed = tool.input.safeParse({
      documentId: 'doc_1',
      operationId: 'op_1',
      baseRevision: 0,
      tool: 'brush',
      points: [{ x: 0, y: 0 }],
      color: '#fff',
      selectionMode: 'add',
    })
    assert.equal(parsed.success, false)
  })
})

describe('与应用层契约的一致性（只读类型，不产生运行时依赖）', () => {
  it('应用层 CommandResult 能被 wire schema 接受', async () => {
    const { commandSucceeded } = await import('@pas/application')
    const outcome = commandSucceeded({
      documentId: 'doc_1',
      operationId: 'op_1',
      baseRevision: 3,
      revision: 4,
      changedBounds: [{ x: 0, y: 0, width: 1, height: 1 }],
    })
    const parsed = commandResultSchema.safeParse(outcome)
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues ?? []))
  })

  it('字段集合保持同步（多一个或少一个都会失败）', async () => {
    const { commandFailed } = await import('@pas/application')
    const failed = commandFailed({
      documentId: 'doc_1',
      operationId: 'op_2',
      committed: false,
      error: { code: 'REVISION_CONFLICT', message: '过期', retryable: true },
    })
    assert.equal(commandResultSchema.safeParse(failed).success, true)
  })

  it('对外限制表来自领域常量，不重复定义数字', async () => {
    const domain = await import('@pas/domain')
    const { LIMITS } = await import('@pas/protocol')
    assert.equal(LIMITS.maxDocumentSize, domain.MAX_DOCUMENT_DIMENSION)
    assert.equal(LIMITS.maxLayers, domain.MAX_LAYERS)
    assert.equal(LIMITS.maxPaletteEntries, domain.MAX_PALETTE_ENTRIES)
    assert.equal(LIMITS.maxBrushSize, domain.MAX_BRUSH_SIZE)
    assert.equal(LIMITS.maxPlanSteps, domain.MAX_PLAN_STEPS)
    assert.equal(LIMITS.maxPointsPerCommand, domain.MAX_POINTS_PER_COMMAND)
    assert.equal(LIMITS.maxIdLength, domain.MAX_ID_LENGTH)
    assert.equal(LIMITS.maxTextLength, domain.MAX_TEXT_LENGTH)
  })
})

describe('资源 URI 白名单', () => {
  it('接受规范视图与导出 URI', () => {
    assert.equal(isResourceUri(viewResourceUri('doc_1', 18, 'v1_abc')), true)
    assert.equal(
      isResourceUri('pixel-art://documents/doc_1/revisions/18/exports/exp_1'),
      true,
    )
  })

  it('拒绝本地路径、目录遍历与非白名单 scheme', () => {
    assert.equal(isResourceUri('file:///C:/secret.png'), false)
    assert.equal(isResourceUri('pixel-art://documents/../revisions/1/views/x'), false)
    assert.equal(isResourceUri('pixel-art://documents/doc_1/revisions/1/views/../../x'), false)
    assert.equal(isResourceUri('https://example.com/x.png'), false)
  })
})
