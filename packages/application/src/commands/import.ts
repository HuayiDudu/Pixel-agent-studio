import {
  DomainError,
  createLayer,
  type DocumentState,
  type Layer,
  type Pixel,
} from '@pas/domain'
import type { ImportPixelsPayload } from '../payloads.ts'
import { structureExecution } from './shared.ts'
import { defineCommand } from './types.ts'

/**
 * 导入像素（内部命令，供 `import_png` 与 Web 上传使用）。
 *
 * 输入是**原始 RGBA 字节的 base64**（L1 负责把 PNG 解码成它），这样：
 * - 应用层不依赖 PNG 编解码器；
 * - 尺寸与 `fit` 策略在这里判，导入的像素只作为像素存在，不会被赋予物体语义。
 */

function decodeRgba(base64: string): Uint8Array {
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(Buffer.from(base64, 'base64'))
  } catch {
    throw new DomainError('INVALID_ARGUMENT', 'pixels 不是合法的 base64')
  }
  if (bytes.length === 0 || bytes.length % 4 !== 0) {
    throw new DomainError('INVALID_ARGUMENT', 'pixels 长度必须是 4 的倍数（RGBA8）')
  }
  return bytes
}

function toPixels(bytes: Uint8Array): Uint32Array {
  const pixels = new Uint32Array(bytes.length / 4)
  for (let i = 0; i < pixels.length; i += 1) {
    const offset = i * 4
    pixels[i] =
      ((bytes[offset]! * 0x1000000 + bytes[offset + 1]! * 0x10000 + bytes[offset + 2]! * 0x100 + bytes[offset + 3]!) >>> 0) as Pixel
  }
  return pixels
}

/** 按画布尺寸重采样：只支持整数倍（不猜插值），否则要求调用方显式选择。 */
function fitPixels(
  source: Uint32Array,
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
  fit: ImportPixelsPayload['fit'],
): Uint32Array {
  if (sourceWidth === targetWidth && sourceHeight === targetHeight) return source
  if (fit === 'error') {
    throw new DomainError('INVALID_ARGUMENT', '导入图像尺寸与画布不一致（可用 fit=scale-nearest 或 fit=crop）', {
      image: { width: sourceWidth, height: sourceHeight },
      canvas: { width: targetWidth, height: targetHeight },
    })
  }
  if (fit === 'crop') {
    const out = new Uint32Array(targetWidth * targetHeight)
    for (let y = 0; y < Math.min(sourceHeight, targetHeight); y += 1) {
      for (let x = 0; x < Math.min(sourceWidth, targetWidth); x += 1) {
        out[y * targetWidth + x] = source[y * sourceWidth + x]!
      }
    }
    return out
  }
  // scale-nearest：仅接受整数倍缩放，避免引入插值颜色。
  const factorX = targetWidth / sourceWidth
  const factorY = targetHeight / sourceHeight
  if (!Number.isInteger(factorX) || factorX !== factorY || factorX < 1) {
    throw new DomainError('INVALID_ARGUMENT', 'fit=scale-nearest 只支持整数倍等比放大，请先自行缩放图片')
  }
  const out = new Uint32Array(targetWidth * targetHeight)
  for (let y = 0; y < targetHeight; y += 1) {
    for (let x = 0; x < targetWidth; x += 1) {
      out[y * targetWidth + x] = source[Math.floor(y / factorX) * sourceWidth + Math.floor(x / factorX)]!
    }
  }
  return out
}

export const importPixelsCommand = defineCommand<ImportPixelsPayload>('import_pixels', (context, payload) => {
  const document = context.document
  if (!Number.isInteger(payload.width) || !Number.isInteger(payload.height) || payload.width <= 0 || payload.height <= 0) {
    throw new DomainError('INVALID_ARGUMENT', '导入图像的宽高必须是正整数')
  }
  const bytes = decodeRgba(payload.pixels)
  if (bytes.length !== payload.width * payload.height * 4) {
    throw new DomainError('INVALID_ARGUMENT', 'pixels 字节数与 width×height 不一致')
  }
  if (payload.width > 512 || payload.height > 512) {
    throw new DomainError('LIMIT_EXCEEDED', '导入图像单边不得超过 512', { width: payload.width, height: payload.height })
  }
  const fitted = fitPixels(
    toPixels(bytes),
    payload.width,
    payload.height,
    document.width,
    document.height,
    payload.fit ?? 'error',
  )

  if (payload.asNewLayer) {
    const layer: Layer = createLayer({
      id: context.ids.next('layer'),
      width: document.width,
      height: document.height,
      name: payload.name ?? 'Imported',
      // createLayer 只接受单色填充，这里直接替换像素缓冲。
    })
    const withPixels: Layer = { ...layer, pixels: new Uint32Array(fitted) }
    const next: DocumentState = {
      ...document,
      layers: [...document.layers, withPixels],
      activeLayerId: withPixels.id,
    }
    return structureExecution(document, next)
  }

  const target = document.layers.find((layer) => layer.id === (payload.layerId ?? document.activeLayerId))
  if (!target) {
    throw new DomainError('INVALID_ARGUMENT', '目标图层不存在（导入前请先创建或选择图层）')
  }
  const replaced: Layer = { ...target, pixels: new Uint32Array(fitted) }
  const next: DocumentState = {
    ...document,
    layers: document.layers.map((layer) => (layer.id === target.id ? replaced : layer)),
  }
  return structureExecution(document, next)
})

