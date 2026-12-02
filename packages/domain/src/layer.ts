import { DomainError } from './errors.ts'
import { MAX_NAME_LENGTH } from './limits.ts'
import type { Pixel } from './pixel.ts'

/**
 * 图层。pixels 为 RGBA8 位图，行优先（从左到右、从上到下），长度必须等于 width × height。
 * 图层数组在文档中按从底到顶的顺序存储。
 */
export interface Layer {
  readonly id: string
  readonly name: string
  readonly visible: boolean
  /** 0—255 的整数，避免跨端浮点差异。 */
  readonly opacity: number
  readonly pixels: Uint32Array
}

export interface CreateLayerOptions {
  readonly id: string
  readonly width: number
  readonly height: number
  readonly name?: string
  readonly visible?: boolean
  readonly opacity?: number
  /** 填充色，默认全透明。 */
  readonly fill?: Pixel
}

export function createLayer(options: CreateLayerOptions): Layer {
  const { id, width, height } = options
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new DomainError('INVALID_ARGUMENT', `图层尺寸非法：${width}×${height}`)
  }
  const capacity = width * height
  const pixels = new Uint32Array(capacity)
  if (options.fill !== undefined && options.fill !== 0) {
    pixels.fill(options.fill)
  }
  return {
    id,
    name: options.name ?? id,
    visible: options.visible ?? true,
    opacity: options.opacity ?? 255,
    pixels,
  }
}

export function validateLayer(layer: Layer, width: number, height: number): void {
  if (layer.pixels.length !== width * height) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `图层 ${layer.id} 的像素长度 ${layer.pixels.length} 与文档尺寸 ${width}×${height} 不一致`,
    )
  }
  if (!Number.isInteger(layer.opacity) || layer.opacity < 0 || layer.opacity > 255) {
    throw new DomainError('INVALID_ARGUMENT', `图层 ${layer.id} 的透明度必须是 0—255 的整数`)
  }
}

/** 深拷贝像素缓冲；Layer 是不可变读取的，修改一律先克隆。 */
export function cloneLayer(layer: Layer): Layer {
  return { ...layer, pixels: new Uint32Array(layer.pixels) }
}

export function withOpacity(layer: Layer, opacity: number): Layer {
  if (!Number.isInteger(opacity) || opacity < 0 || opacity > 255) {
    throw new DomainError('INVALID_ARGUMENT', `透明度必须是 0—255 的整数，收到 ${String(opacity)}`)
  }
  return { ...layer, opacity }
}

export function withVisibility(layer: Layer, visible: boolean): Layer {
  return { ...layer, visible }
}

export function withName(layer: Layer, name: string): Layer {
  const trimmed = name.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH) {
    throw new DomainError('INVALID_ARGUMENT', `图层名称必须是 1—${MAX_NAME_LENGTH} 个字符`)
  }
  return { ...layer, name: trimmed }
}
