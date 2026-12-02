import type { Bounds, DocumentState, Selection } from '@pas/domain'

/**
 * 一条命令对文档的**实际写入**（只保留"写完之后"的状态）。
 *
 * 用途只有一个：崩溃恢复时按日志顺序覆盖。因为它不参与业务判断，
 * 所以与撤销用的 `HistoryChange`（含 before）分开定义，避免两套语义混用。
 */
export interface RegionWrite {
  readonly layerId: string
  readonly bounds: Bounds
  readonly after: Uint32Array
}

export type EffectiveChange =
  | {
      readonly kind: 'pixels'
      readonly regions: readonly RegionWrite[]
      /** 同一条命令顺带改选区时（move_selection），恢复时也要还原选区。 */
      readonly selection?: Selection
    }
  | { readonly kind: 'document'; readonly document: DocumentState }
