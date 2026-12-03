import type {
  ActorIdentity,
  Bounds,
  DocumentState,
  Layer,
  Palette,
  Selection,
  SemanticNode,
} from '@pas/domain'

/**
 * 历史与逆操作（L3）。
 *
 * 为什么不用整篇文档快照做撤销：512×512×16 层一次深拷贝约 16MB，
 * 每条命令都存一份会不可接受。因此按变更类型分开存：
 * - 像素命令：只存脏区域的 before/after（内核已经产出 before，after 在此抓取）；
 * - 结构命令：只存"结构与属性"（图层数组、调色板、选区、语义节点），
 *   图层像素缓冲与当前文档**共享引用**，不复制。
 *
 * 由此得到一条明确语义：撤销结构性命令只恢复结构，不回滚后来发生的像素内容；
 * 像素内容由各自的像素命令负责撤销。这条投影规则写在 dev/docs/specs/m2-state-and-recovery.md。
 */

export interface RegionChange {
  readonly layerId: string
  readonly bounds: Bounds
  readonly before: Uint32Array
  readonly after: Uint32Array
}

/** 结构性快照：共享像素缓冲，只复制结构层。 */
export interface StructureSnapshot {
  readonly layers: readonly Layer[]
  readonly activeLayerId: string | null
  readonly palette: Palette
  readonly selection: Selection
  readonly nodes: readonly SemanticNode[]
}

export type HistoryChange =
  | {
      readonly kind: 'pixels'
      readonly regions: readonly RegionChange[]
      /** 同时改变选区的命令（move_selection）才需要。 */
      readonly selectionBefore?: Selection
      readonly selectionAfter?: Selection
    }
  | { readonly kind: 'structure'; readonly before: StructureSnapshot; readonly after: StructureSnapshot }

export interface HistoryEntry {
  readonly operationId: string
  readonly tool: string
  readonly actor: ActorIdentity
  readonly baseRevision: number
  /** 该命令提交后的版本。 */
  readonly revision: number
  readonly changedBounds: readonly Bounds[]
  readonly change: HistoryChange
  /** 被撤销后置 true；重做后回 false。 */
  undone: boolean
}

export function structureSnapshot(document: DocumentState): StructureSnapshot {
  return {
    layers: document.layers,
    activeLayerId: document.activeLayerId,
    palette: document.palette,
    selection: document.selection,
    nodes: document.nodes,
  }
}

/** 只替换结构字段，保留 revision 与像素缓冲。 */
export function applyStructure(document: DocumentState, snapshot: StructureSnapshot): DocumentState {
  return { ...document, ...snapshot }
}

export interface CommandHistoryOptions {
  /** 最多保留多少条可撤销记录（超出后丢弃最旧，仍保留在持久化日志里）。 */
  readonly limit?: number
}

const DEFAULT_HISTORY_LIMIT = 1000

export class CommandHistory {
  readonly #limit: number
  readonly #entries: HistoryEntry[] = []

  constructor(options: CommandHistoryOptions = {}) {
    this.#limit = options.limit ?? DEFAULT_HISTORY_LIMIT
    if (!Number.isInteger(this.#limit) || this.#limit < 1) {
      throw new RangeError(`历史容量必须是正整数，收到 ${String(this.#limit)}`)
    }
  }

  get size(): number {
    return this.#entries.length
  }

  get entries(): readonly HistoryEntry[] {
    return this.#entries
  }

  append(entry: HistoryEntry): void {
    this.#entries.push(entry)
    while (this.#entries.length > this.#limit) this.#entries.shift()
  }

  /** 最近一条尚未撤销、且 operationId 匹配的记录。 */
  findUndoable(operationId: string): HistoryEntry | undefined {
    for (let i = this.#entries.length - 1; i >= 0; i -= 1) {
      const entry = this.#entries[i]!
      if (!entry.undone && entry.operationId === operationId) return entry
    }
    return undefined
  }

  /** 最近一条被撤销、且 operationId 匹配的记录（供 redo 使用）。 */
  findRedoable(operationId: string): HistoryEntry | undefined {
    for (let i = this.#entries.length - 1; i >= 0; i -= 1) {
      const entry = this.#entries[i]!
      if (entry.undone && entry.operationId === operationId) return entry
    }
    return undefined
  }

  /** 没有指定目标时撤销最近一条可撤销记录。 */
  latestUndoable(): HistoryEntry | undefined {
    for (let i = this.#entries.length - 1; i >= 0; i -= 1) {
      const entry = this.#entries[i]!
      if (!entry.undone) return entry
    }
    return undefined
  }

  latestRedoable(): HistoryEntry | undefined {
    for (let i = this.#entries.length - 1; i >= 0; i -= 1) {
      const entry = this.#entries[i]!
      if (entry.undone) return entry
    }
    return undefined
  }

  /** 按计划步骤收集命令（步骤撤销用；M2 只提供查询，批次执行在 M2.5）。 */
  entriesForOperations(operationIds: readonly string[]): readonly HistoryEntry[] {
    const wanted = new Set(operationIds)
    return this.#entries.filter((entry) => !entry.undone && wanted.has(entry.operationId))
  }

  markUndone(entry: HistoryEntry): void {
    entry.undone = true
  }

  markRedone(entry: HistoryEntry): void {
    entry.undone = false
  }

  clear(): void {
    this.#entries.length = 0
  }
}
