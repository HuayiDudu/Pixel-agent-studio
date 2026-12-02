import { type Layer, type Pixel, createLayer } from '@pas/domain'
import { hashPixels } from '../src/hash.ts'

export const CANVAS = { width: 8, height: 8 } as const

export function makeLayer(width = CANVAS.width, height = CANVAS.height, fill: Pixel = 0): Layer {
  return createLayer({ id: 'layer_test', width, height, fill })
}

export function pixelAt(layer: Layer, width: number, x: number, y: number): Pixel {
  return layer.pixels[y * width + x] ?? 0
}

export function hashLayer(layer: Layer, width: number, height: number): string {
  return hashPixels(width, height, layer.pixels)
}

/** 把图层渲染成可读的字符网格，便于断言“已知答案”的像素图案。 */
export function renderLayer(layer: Layer, width: number, height: number): string[] {
  const rows: string[] = []
  for (let y = 0; y < height; y += 1) {
    let row = ''
    for (let x = 0; x < width; x += 1) {
      const value = layer.pixels[y * width + x] ?? 0
      row += value === 0 ? '.' : '#'
    }
    rows.push(row)
  }
  return rows
}

export function countOpaque(layer: Layer): number {
  let count = 0
  for (const value of layer.pixels) {
    if ((value & 0xff) !== 0) count += 1
  }
  return count
}
