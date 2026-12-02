import type { ActorIdentity, Bounds, DocumentState, Revision } from '@pas/domain'
import type { EffectiveChange } from '../changes.ts'
import type { HistoryChange } from '../history.ts'
import type { DocumentSession } from '../session.ts'
import type { IdSource } from '../ports.ts'

/**
 * 命令处理器契约（L3 内部）。
 *
 * 一个处理器只做一件事：把"已通过身份、编辑权、版本检查的载荷"应用到文档上，
 * 并如实报告三样东西——改了什么（changedBounds）、怎样撤销（history）、
 * 以及写入日志要重放的内容（effect）。它不递增 revision、不发布事件、不写磁盘。
 */

export interface CommandContext {
  readonly session: DocumentSession
  readonly document: DocumentState
  readonly actor: ActorIdentity
  readonly operationId: string
  readonly baseRevision: Revision
  /** 逻辑时间（毫秒），来自 Clock；处理器不得直接读系统时间。 */
  readonly now: number
  readonly ids: IdSource
}

/**
 * 日志重放所需的最小事实：像素命令记录写入后的区域，结构命令记录整篇文档。
 * 只存"写完之后的状态"，恢复时按日志顺序覆盖即可，不需要重放算法。
 */
export type { EffectiveChange }

export interface CommandExecution {
  /** 文档是否真的变了；false 表示无操作（例如填充同色、擦除空气），不产生版本。 */
  readonly committed: boolean
  readonly changedBounds: readonly Bounds[]
  /** 供撤销使用的逆信息；undo/redo 自身返回 null。 */
  readonly history: HistoryChange | null
  /** 结构命令返回新文档（像素命令直接就地改像素，无需返回）。 */
  readonly document?: DocumentState
  readonly effect: EffectiveChange | null
}

export type CommandHandler<P> = (context: CommandContext, payload: P) => CommandExecution

export interface CommandDefinition<P = unknown> {
  readonly tool: string
  readonly handler: CommandHandler<P>
}

export function defineCommand<P>(tool: string, handler: CommandHandler<P>): CommandDefinition<P> {
  return { tool, handler }
}

export type AnyCommandDefinition = CommandDefinition<never>
