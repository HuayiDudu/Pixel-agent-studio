import type { ApplicationEvent } from './ports.ts'

/**
 * 事件日志（L3 的内存环形缓冲）。
 *
 * `seq` 单调递增，与 `revision` 分离：一次提交可能产生 0 或 N 条事件。
 * `get_events(afterSeq)` 从这里读；游标早于缓冲区起点时返回 gap，让客户端全量重新观察，
 * 而不是悄悄丢事件（AC-07 / 开发文档 §7）。
 */

export interface LoggedEvent {
  readonly seq: number
  readonly event: ApplicationEvent
}

export interface EventPage {
  readonly events: readonly LoggedEvent[]
  readonly nextSeq: number
  readonly hasMore: boolean
  /** 请求的游标已被淘汰：客户端必须做全量状态替换。 */
  readonly gap: boolean
}

export class EventLog {
  readonly #byDocument = new Map<string, LoggedEvent[]>()
  readonly #limit: number

  constructor(limit = 512) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError('事件缓冲容量必须是正整数')
    this.#limit = limit
  }

  append(documentId: string, seq: number, event: ApplicationEvent): void {
    const buffer = this.#byDocument.get(documentId) ?? []
    buffer.push({ seq, event })
    while (buffer.length > this.#limit) buffer.shift()
    this.#byDocument.set(documentId, buffer)
  }

  /** 最新序号（没有事件时为 0）。 */
  latestSeq(documentId: string): number {
    const buffer = this.#byDocument.get(documentId)
    return buffer?.[buffer.length - 1]?.seq ?? 0
  }

  read(documentId: string, afterSeq: number, limit: number): EventPage {
    const buffer = this.#byDocument.get(documentId) ?? []
    const oldest = buffer[0]?.seq
    const gap = oldest !== undefined && afterSeq > 0 && afterSeq < oldest - 1
    const events = buffer.filter((entry) => entry.seq > afterSeq).slice(0, limit)
    const nextSeq = events[events.length - 1]?.seq ?? afterSeq
    const hasMore = buffer.some((entry) => entry.seq > nextSeq)
    return { events, nextSeq, hasMore, gap }
  }

  clear(documentId: string): void {
    this.#byDocument.delete(documentId)
  }
}
