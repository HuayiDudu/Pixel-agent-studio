import {
  DomainError,
  fromHexColor,
  isPixel,
  packRgba,
  type Pixel,
  type Rgba,
} from '@pas/domain'

/** MCP wire 里允许的颜色写法：RGBA 对象或十六进制串（省略 alpha 视为 255）。 */
export type ColorInput = Rgba | string

/**
 * 把 wire 颜色转成规范化像素值。
 *
 * 协议层只校验"是对象还是字符串"这种结构，具体数值范围与解析在应用层完成，
 * 失败统一 INVALID_ARGUMENT（错误归属见 dev/docs/specs/responsibility-and-errors.md §2）。
 */
export function resolveColor(input: ColorInput | undefined, field = 'color'): Pixel {
  if (input === undefined) {
    throw new DomainError('INVALID_ARGUMENT', `缺少必填参数 ${field}`)
  }
  if (typeof input === 'string') {
    try {
      return fromHexColor(input)
    } catch {
      throw new DomainError('INVALID_ARGUMENT', `${field} 不是合法十六进制颜色：${input.slice(0, 16)}`)
    }
  }
  const { r, g, b, a } = input
  for (const [name, value] of Object.entries({ r, g, b, a })) {
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new DomainError('INVALID_ARGUMENT', `${field}.${name} 必须是 0—255 的整数`)
    }
  }
  const pixel = packRgba({ r, g, b, a })
  if (!isPixel(pixel)) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 不是合法 RGBA8 颜色`)
  }
  return pixel
}
