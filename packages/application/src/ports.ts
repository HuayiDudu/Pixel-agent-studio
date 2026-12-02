import type { ActorKind, Bounds, MachineError, Revision } from '@pas/domain'

/**
 * 应用层端口（ports）：应用层只声明"我需要什么能力"，具体实现放在适配器。
 *
 * 当前版本不持久化文档：画作只存在于进程内存，关闭核心即丢失；
 * 需要保留画面时由调用方通过 `export_png(directory)` 写出 PNG。
 */

/** 逻辑时钟。租约空闲倒计时、事件时间戳都通过它，便于可控测试。 */
export interface Clock {
  now(): number
}

/** 标识符生成。文档、图层、节点、颜色条目都用它，测试可注入确定性实现。 */
export interface IdSource {
  next(prefix: string): string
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
