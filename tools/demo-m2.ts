/**
 * M2 演示：创建 → 获取编辑权 → 连续绘制 → 撤销。
 *
 * 运行：node --import ./tools/ts-resolve.mjs tools/demo-m2.ts
 *
 * 本版本不持久化：文档只存在于内存，进程结束时未导出的内容即丢失。
 * 演示只走公开接口（应用服务），不直接碰内核。
 */
import { rgba, type ActorIdentity } from '@pas/domain'
import { compositeLayers, hashPixels } from '@pas/kernel'
import { createDocumentService } from '@pas/application'

const AGENT: ActorIdentity = { kind: 'agent', id: 'demo-agent' }

function hashOf(layers: Parameters<typeof compositeLayers>[0], width: number, height: number): string {
  return hashPixels(width, height, compositeLayers(layers, width, height))
}

const service = createDocumentService()

const created = await service.create({
  operationId: 'op_create',
  width: 32,
  height: 32,
  background: rgba(0x1d, 0x2b, 0x53, 255),
  actor: AGENT,
})
const documentId = created.documentId
const acquired = await service.leases.acquire({
  documentId,
  operationId: 'op_acquire',
  baseRevision: created.revision,
  actor: AGENT,
})
console.log(`document ${documentId}: create ok, lease=${acquired.granted ? acquired.lease.state : 'denied'}`)

const commands: { op: string; payload: Record<string, unknown> }[] = [
  { op: 'op_sky', payload: { tool: 'rect', mode: 'fill', points: [{ x: 0, y: 0 }, { x: 31, y: 12 }], color: '#0d122a' } },
  { op: 'op_wall', payload: { tool: 'rect', mode: 'fill', points: [{ x: 8, y: 14 }, { x: 23, y: 27 }], color: '#ab5236' } },
  { op: 'op_roof', payload: { tool: 'line', points: [{ x: 4, y: 14 }, { x: 15, y: 4 }, { x: 27, y: 14 }], color: '#ef7d57' } },
  { op: 'op_window', payload: { tool: 'rect', mode: 'stroke', points: [{ x: 12, y: 18 }, { x: 19, y: 23 }], color: '#ffcd75' } },
]

let revision = created.revision
for (const { op, payload } of commands) {
  const result = await service.submit('draw', { documentId, operationId: op, baseRevision: revision, payload }, AGENT)
  if (result.ok) revision = result.revision ?? revision
  console.log(
    `${op.padEnd(9)} ok=${result.ok} committed=${result.committed} revision=${result.revision ?? '-'} ` +
      `bounds=${JSON.stringify(result.changedBounds?.[0] ?? null)}`,
  )
}

// 撤销最后一个命令，验证历史回滚
const undo = await service.submit(
  'undo',
  { documentId, operationId: 'op_undo_window', baseRevision: revision, payload: { target: { operationId: 'op_window' } } },
  AGENT,
)
console.log(`undo      ok=${undo.ok} revision=${undo.revision ?? '-'}`)

const live = service.session(documentId).document
console.log(`\nlive: revision=${live.revision} hash=${hashOf(live.layers, live.width, live.height)}`)
console.log('文档只在内存中：结束进程后未导出的内容会丢失。')

await service.close(documentId)
