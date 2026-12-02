import type { ActorKind, Bounds, DocumentState, MachineError, Revision } from '@pas/domain'
import type { EffectiveChange } from './changes.ts'

/**
 * 应用层端口（ports）：应用层只声明"我需要什么能力"，具体实现放在适配器。
 *
 * 这样 L3 不 import 任何 I/O 具体实现（文件、PNG 编码、HTTP），
 * 依赖方向保持 L3 → 端口 ← 适配器，测试可注入内存实现。
 */

/** 逻辑时钟。租约空闲倒计时、事件时间戳都通过它，便于可控测试。 */
export interface Clock {
  now(): number
}

/** 标识符生成。文档、图层、节点、颜色条目都用它，测试可注入确定性实现。 */
export interface IdSource {
  next(prefix: string): string
}

/** 持久化端口：快照 + 追加日志（A1 适配器实现）。 */
export interface JournalEntry {
  readonly documentId: string
  readonly seq: number
  readonly revision: Revision
  readonly operationId: string
  readonly committed: boolean
  readonly actor: ActorKind
  readonly tool?: string
  readonly changedBounds?: readonly Bounds[]
  readonly summary?: string
  /** 恢复时重放用；缺失表示该条日志无法用于重建状态。 */
  readonly change?: EffectiveChange
}

export interface PersistedSnapshot {
  readonly document: DocumentState
  readonly revision: Revision
  readonly seq: number
}

export interface PersistencePort {
  saveSnapshot(snapshot: PersistedSnapshot): Promise<void>
  appendJournal(entry: JournalEntry): Promise<void>
  loadLatest(projectId: string): Promise<PersistedSnapshot | null>
}

/** 投影端口：结构树 + PNG 视图（A2 适配器实现）。 */
export interface ViewRequest {
  readonly documentId: string
  readonly revision: Revision
  readonly scale: number | 'fit'
  readonly region?: Bounds
  readonly layerIds?: readonly string[]
  readonly inline: boolean
  readonly maxInlineBytes: number
}

export interface ViewResult {
  readonly scale: number
  readonly bytes?: Uint8Array
  readonly mimeType: 'image/png'
  readonly resourceUri?: string
  readonly inlineOmitted?: string
}

export interface ProjectionPort {
  renderView(request: ViewRequest): Promise<ViewResult>
}

/** 事件发布端口：应用层产生事件，传送方式（MCP/WS）由边界决定。 */
export interface EventSink {
  publish(event: ApplicationEvent): void
}

export type ApplicationEvent =
  | {
      readonly type: 'document.changed'
      readonly documentId: string
      readonly seq: number
      readonly revision: Revision
      readonly operationId: string
      readonly actor: ActorKind
      readonly changedBounds?: readonly Bounds[]
      readonly summary?: string
    }
  | {
      readonly type: 'selection.changed'
      readonly documentId: string
      readonly seq: number
      readonly revision: Revision
      readonly bounds: Bounds | null
    }
  | {
      readonly type: 'lease.changed'
      readonly documentId: string
      readonly holder: 'user' | 'agent' | 'none'
      readonly generation: number
      readonly state: 'idle' | 'writing' | 'handoff' | 'closed'
      readonly reason?: string
      readonly requestId?: string
    }
  | {
      readonly type: 'plan.changed'
      readonly documentId: string
      readonly planId: string
      readonly stepId: string | null
      readonly status: string
      readonly revision: Revision
    }
  | {
      readonly type: 'task.updated'
      readonly documentId: string
      readonly taskId: string
      readonly status: string
      readonly completedCommands: number
    }
  | {
      readonly type: 'projection.failed'
      readonly documentId: string
      readonly revision: Revision
      readonly error: MachineError
    }
  | {
      readonly type: 'persistence.changed'
      readonly documentId: string
      readonly persistedRevision: Revision
      readonly error?: MachineError
    }
