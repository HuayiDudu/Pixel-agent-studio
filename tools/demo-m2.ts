/**
 * M2 端到端演示：创建 → 获取编辑权 → 连续绘制 → 撤销 → 落盘 → 崩溃恢复。
 *
 * 运行：node --import ./tools/ts-resolve.mjs tools/demo-m2.ts
 *
 * 演示只走公开接口（应用服务 + 持久化适配器），不直接碰内核：
 * 这正是 M3 的 MCP 边界将要接入的那一层。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { rgba, type ActorIdentity } from '@pas/domain'
import { compositeLayers, hashPixels } from '@pas/kernel'
import { createDocumentService } from '@pas/application'
import { FilePersistence, recoverProject } from '@pas/persistence'

const AGENT: ActorIdentity = { kind: 'agent', id: 'demo-agent' }

function hashOf(layers: Parameters<typeof compositeLayers>[0], width: number, height: number): string {
  return hashPixels(width, height, compositeLayers(layers, width, height))
}

const root = await mkdtemp(path.join(tmpdir(), 'pas-m2-demo-'))
const store = new FilePersistence({ root, projectId: 'cabin', fsync: false })
const service = createDocumentService({ persistence: store })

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

// 先存一份快照（revision 0），后续命令只进日志——模拟"还没手动保存就崩溃"。
await service.save(documentId)
console.log('snapshot saved at revision 0')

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
const liveHash = hashOf(live.layers, live.width, live.height)
console.log(`\nlive: revision=${live.revision} hash=${liveHash}`)

// 模拟崩溃：丢弃内存，只根据磁盘上的快照 + 日志恢复
const recovered = await recoverProject(store)
const recoveredHash = hashOf(recovered.document.layers, recovered.document.width, recovered.document.height)
console.log(`recovered: revision=${recovered.revision} replayed=${recovered.replayedEntries} hash=${recoveredHash}`)
console.log(`hash match: ${liveHash === recoveredHash}`)

await rm(root, { recursive: true, force: true })
