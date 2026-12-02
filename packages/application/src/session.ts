import { cloneDocument, type DocumentState, type Revision } from '@pas/domain'
import { CommandHistory, type CommandHistoryOptions, type HistoryEntry } from './history.ts'
import { IdempotencyTable, IDEMPOTENCY_LIMIT } from './idempotency.ts'

/**
 * 单文档会话（L3 的聚合根）。
 *
 * 职责边界：
 * - 持有当前文档值与 revision（唯一递增点）；
 * - 持有历史（逆补丁）与幂等表；
 * - 提供不可变快照入口（深拷贝像素），供观察、导出与测试使用；
 * - **不做**像素算法（走内核）、不做 I/O。
 *
 * 文档只存在于内存：核心进程结束时未导出的内容即丢失。
 */
export interface DocumentSessionOptions {
  readonly history?: CommandHistoryOptions
  readonly idempotencyLimit?: number
}

export class DocumentSession {
  #document: DocumentState
  readonly #history: CommandHistory
  readonly #idempotency: IdempotencyTable
  #seq = 0

  constructor(document: DocumentState, options: DocumentSessionOptions = {}) {
    this.#document = document
    this.#history = new CommandHistory(options.history)
    this.#idempotency = new IdempotencyTable(options.idempotencyLimit ?? IDEMPOTENCY_LIMIT)
  }

  get document(): DocumentState {
    return this.#document
  }

  get documentId(): string {
    return this.#document.id
  }

  get revision(): Revision {
    return this.#document.revision
  }

  get revisionValue(): DocumentState['revision'] {
    return this.#document.revision
  }

  get seq(): number {
    return this.#seq
  }

  get history(): CommandHistory {
    return this.#history
  }

  get idempotency(): IdempotencyTable {
    return this.#idempotency
  }

  nextSeq(): number {
    this.#seq += 1
    return this.#seq
  }

  nextRevision(): Revision {
    return this.#document.revision + 1
  }

  /** 幂等条件：新版本必须严格等于当前版本 + 1，防止跳号或回退。 */
  commit(next: DocumentState): DocumentState {
    if (next.revision !== this.#document.revision + 1) {
      throw new Error(
        `提交版本必须连续：当前 ${this.#document.revision}，收到 ${next.revision}`,
      )
    }
    this.#document = next
    return this.#document
  }

  /** 供恢复流程直接替换文档（revision 由调用方校验）。 */
  replace(document: DocumentState): void {
    this.#document = document
  }

  /** 深拷贝快照：观察、导出与测试拿到后不会被子命令改写（ARC-04）。 */
  snapshot(): DocumentState {
    return cloneDocument(this.#document)
  }

  rememberHistory(entry: HistoryEntry): void {
    this.#history.append(entry)
  }

  /** 关闭文档时释放引用，避免历史长期占用像素缓冲。 */
  dispose(): void {
    this.#history.clear()
    this.#idempotency.clear()
  }
}
