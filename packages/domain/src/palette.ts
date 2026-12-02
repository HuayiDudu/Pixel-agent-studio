import { DomainError } from './errors.ts'
import { MAX_PALETTE_ENTRIES } from './limits.ts'
import { rgba, type Pixel } from './pixel.ts'

/** 调色板条目：RGBA8 颜色，修改条目不隐式重写既有像素（PRD-F-027）。 */
export interface PaletteEntry {
  readonly id: string
  readonly name: string
  readonly color: Pixel
}

export interface Palette {
  readonly id: string
  readonly entries: readonly PaletteEntry[]
  readonly activeEntryId: string | null
}

export interface CreatePaletteOptions {
  readonly id: string
  readonly colors?: readonly Pixel[]
  readonly activeIndex?: number
}

export function createPalette(options: CreatePaletteOptions): Palette {
  const colors = options.colors ?? []
  if (colors.length > MAX_PALETTE_ENTRIES) {
    throw new DomainError('LIMIT_EXCEEDED', `调色板最多 ${MAX_PALETTE_ENTRIES} 个条目`)
  }
  const entries = colors.map<PaletteEntry>((color, index) => ({
    id: `color_${index}`,
    name: `color_${index}`,
    color,
  }))
  const activeIndex = options.activeIndex ?? (entries.length > 0 ? 0 : -1)
  const active = entries[activeIndex]
  return { id: options.id, entries, activeEntryId: active?.id ?? null }
}

export function validatePalette(palette: Palette): void {
  if (palette.entries.length > MAX_PALETTE_ENTRIES) {
    throw new DomainError('LIMIT_EXCEEDED', `调色板最多 ${MAX_PALETTE_ENTRIES} 个条目`)
  }
  const seen = new Set<string>()
  for (const entry of palette.entries) {
    if (seen.has(entry.id)) {
      throw new DomainError('INVALID_ARGUMENT', `调色板条目 ID 重复：${entry.id}`)
    }
    seen.add(entry.id)
    const value = entry.color
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
      throw new DomainError('INVALID_ARGUMENT', `调色板条目 ${entry.id} 的颜色非法`)
    }
  }
  if (palette.activeEntryId !== null && !seen.has(palette.activeEntryId)) {
    throw new DomainError('INVALID_ARGUMENT', `活动调色板条目不存在：${palette.activeEntryId}`)
  }
}

export function findPaletteEntry(palette: Palette, entryId: string): PaletteEntry | undefined {
  return palette.entries.find((entry) => entry.id === entryId)
}

/** 默认调色板：16 色，便于 Agent 在无指定调色板时也有稳定起点。 */
export const DEFAULT_PALETTE_COLORS: readonly Pixel[] = [
  rgba(0x00, 0x00, 0x00),
  rgba(0x1d, 0x2b, 0x53),
  rgba(0x5f, 0x57, 0x4e),
  rgba(0x7e, 0x25, 0x53),
  rgba(0x00, 0x87, 0x51),
  rgba(0xab, 0x52, 0x36),
  rgba(0x2c, 0x2c, 0x3c),
  rgba(0x99, 0x9d, 0xa4),
  rgba(0x1e, 0x1e, 0x28),
  rgba(0x29, 0x66, 0xff),
  rgba(0xef, 0x7d, 0x57),
  rgba(0xff, 0xcd, 0x75),
  rgba(0x4d, 0x9b, 0xe8),
  rgba(0x3e, 0x89, 0x4a),
  rgba(0xdf, 0x71, 0x2b),
  rgba(0xff, 0xf1, 0xe8),
]
