import { type Bounds, intersectBounds, isEmptyBounds } from './bounds.ts'

/**
 * 矩形选区。空选择用 bounds = null 表示（架构设计 5.2）。
 * 所有写命令都必须按活动选区裁剪（PRD-F-024）。
 */
export interface Selection {
  readonly id: string
  readonly bounds: Bounds | null
}

export function createSelection(id: string): Selection {
  return { id, bounds: null }
}

export function selectBounds(id: string, bounds: Bounds): Selection {
  return { id, bounds: isEmptyBounds(bounds) ? null : bounds }
}

export function clearSelection(selection: Selection): Selection {
  return selection.bounds === null ? selection : { id: selection.id, bounds: null }
}

export function isSelectionActive(selection: Selection): boolean {
  return selection.bounds !== null
}

/** 写目标 = 期望区域 ∩ 选区（选区为空时不做裁剪）。 */
export function clipToSelection(region: Bounds, selection: Selection): Bounds {
  const clip = selection.bounds
  if (clip === null) return region
  return intersectBounds(region, clip)
}

/** 选区边界在画布内裁剪后的结果；null 表示空。 */
export function effectiveSelectionBounds(
  selection: Selection,
  canvasWidth: number,
  canvasHeight: number,
): Bounds | null {
  if (selection.bounds === null) return null
  const clipped = intersectBounds(selection.bounds, { x: 0, y: 0, width: canvasWidth, height: canvasHeight })
  return isEmptyBounds(clipped) ? null : clipped
}

export const EMPTY_SELECTION: Selection = { id: 'selection_0', bounds: null }
