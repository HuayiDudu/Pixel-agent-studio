import type { ActorKind } from './actor.ts'
import { type Bounds } from './bounds.ts'
import { MAX_NAME_LENGTH } from './limits.ts'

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

export function validateSemanticNode(node: SemanticNode, canvasWidth: number, canvasHeight: number): void {
  const name = node.name.trim()
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
    throw new Error(`语义节点名称必须是 1—${MAX_NAME_LENGTH} 个字符`)
  }
  const { bounds } = node
  if (bounds.width <= 0 || bounds.height <= 0) {
    throw new Error(`语义节点 ${node.id} 的边界为空`)
  }
  if (
    bounds.x < 0 ||
    bounds.y < 0 ||
    bounds.x + bounds.width > canvasWidth ||
    bounds.y + bounds.height > canvasHeight
  ) {
    throw new Error(`语义节点 ${node.id} 的边界超出画布`)
  }
}

/** 导入产生的节点一律是未命名栅格 / 像素区域，不带物体语义。 */
export function importedRasterNode(
  id: string,
  bounds: Bounds,
  layerIds: readonly string[],
  source: SemanticSource,
): SemanticNode {
  return { id, kind: 'unnamed-raster', name: `imported-${id}`, bounds, layerIds, source }
}
