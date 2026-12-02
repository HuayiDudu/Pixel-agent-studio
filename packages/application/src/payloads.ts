import type { Bounds } from '@pas/domain'
import type { Point } from '@pas/kernel'
import type { ColorInput } from './colors.ts'

/**
 * 命令载荷（L3 入参）。与 MCP 工具 Schema 一一对应，但**不**依赖 protocol 包
 * （protocol 只描述 wire 形状，application 不得 import 它）。
 *
 * L1 边界（M3）负责 zod 解析 → 这些结构；字段漂移由 M3 的契约测试兜底。
 * 所有载荷都不含 actor：身份由连接提供（ARC-02 / AC-13）。
 */

export type DrawTool = 'brush' | 'eraser' | 'line' | 'rect' | 'ellipse'

export interface DrawPayload {
  readonly tool: DrawTool
  readonly points: readonly Point[]
  /** brush / line / rect / ellipse 必填；eraser 忽略。 */
  readonly color?: ColorInput
  readonly size?: number
  readonly layerId?: string
  readonly mode?: 'fill' | 'stroke'
}

export interface FillRegionPayload {
  readonly x: number
  readonly y: number
  readonly color: ColorInput
  readonly layerId?: string
}

export interface SetSelectionPayload {
  readonly bounds: Bounds | null
}

export interface MoveSelectionPayload {
  readonly dx: number
  readonly dy: number
  readonly layerId?: string
}

export interface ReplaceColorsPayload {
  readonly from: ColorInput
  readonly to: ColorInput
  readonly layerIds?: readonly string[]
  readonly selectionOnly?: boolean
}

export type ManageLayersAction =
  | 'add'
  | 'remove'
  | 'rename'
  | 'reorder'
  | 'set-visible'
  | 'set-opacity'
  | 'set-active'

export interface ManageLayersPayload {
  readonly action: ManageLayersAction
  readonly layerId?: string
  readonly name?: string
  readonly visible?: boolean
  readonly opacity?: number
  readonly afterLayerId?: string | null
}

export type ManagePaletteAction = 'add' | 'remove' | 'update' | 'select'

export interface ManagePalettePayload {
  readonly action: ManagePaletteAction
  readonly entryId?: string
  readonly color?: ColorInput
  readonly name?: string
  readonly index?: number
}

export type ManageNodeAction = 'create' | 'rename' | 'delete'

export interface ManageSemanticNodesPayload {
  readonly action: ManageNodeAction
  readonly nodeId?: string
  readonly name?: string
  readonly kind?: 'named-object' | 'pixel-region' | 'unnamed-raster'
  readonly bounds?: Bounds
  readonly layerIds?: readonly string[]
}

/** 内部命令：导入原始 RGBA 像素（L1 把 PNG 解码成它）。 */
export interface ImportPixelsPayload {
  /** base64(RGBA8 字节)，长度必须等于 width × height × 4。 */
  readonly pixels: string
  readonly width: number
  readonly height: number
  readonly fit?: 'error' | 'scale-nearest' | 'crop'
  readonly asNewLayer: boolean
  readonly layerId?: string
  readonly name?: string
}

export type UndoTarget = { readonly operationId: string } | { readonly stepId: string }

export interface UndoRedoPayload {
  readonly target: UndoTarget
}
