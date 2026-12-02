import type { ActorKind } from './actor.ts'
import { type Bounds } from './bounds.ts'

/**
 * Agent 感知树里的语义节点。
 *
 * 命名规则（DEC-07 / PRD-F-028）：节点只来自 Agent 显式创建、用户命名或导入元数据；
 * 任意像素不得被自动推断成“房子”“人物”等确定性物体。导入像素只能得到
 * unnamed-raster / pixel-region。
 */
export type SemanticKind = 'named-object' | 'pixel-region' | 'unnamed-raster'

export interface SemanticSource {
  readonly actor: ActorKind
  readonly operationId: string
}

export interface SemanticNode {
  readonly id: string
  readonly kind: SemanticKind
  readonly name: string
  readonly bounds: Bounds
  readonly layerIds: readonly string[]
  readonly source: SemanticSource
}
