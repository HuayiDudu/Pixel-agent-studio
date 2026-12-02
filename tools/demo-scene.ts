/**
 * M1 演示：只用内核能力画一张 16×16 的小房子，并打印 ASCII 预览与合成哈希。
 *
 * 运行：node --import ./tools/ts-resolve.mjs tools/demo-scene.ts
 */
import { activeLayer, bounds, createDocument, rgba, type Pixel } from '@pas/domain'
import {
  compositeLayers,
  fillArea,
  hashPixels,
  moveSelectionContent,
  paintRect,
  paintStroke,
} from '@pas/kernel'

const doc = createDocument({ id: 'demo_doc', width: 16, height: 16 })
const layer = activeLayer(doc)!
const canvas = { width: doc.width, height: doc.height }

const SKY = rgba(0x1d, 0x2b, 0x53)
const NIGHT = rgba(0x0d, 0x12, 0x2a)
const WALL = rgba(0xab, 0x52, 0x36)
const ROOF = rgba(0xef, 0x7d, 0x57)
const WINDOW = rgba(0xff, 0xcd, 0x75)
const GROUND = rgba(0x00, 0x87, 0x51)

// 天空：整幅底色 + 上半部更暗
fillArea(layer, canvas, 0, 0, { color: SKY })
paintRect(layer, canvas, { x: 0, y: 0 }, { x: 15, y: 6 }, { color: NIGHT, mode: 'fill' })
// 地面
paintRect(layer, canvas, { x: 0, y: 13 }, { x: 15, y: 15 }, { color: GROUND, mode: 'fill' })
// 墙
paintRect(layer, canvas, { x: 4, y: 7 }, { x: 11, y: 13 }, { color: WALL, mode: 'fill' })
// 屋顶：两条斜边 + 一条底边
paintStroke(layer, canvas, [{ x: 2, y: 7 }, { x: 7, y: 2 }, { x: 13, y: 7 }], { color: ROOF })
paintStroke(layer, canvas, [{ x: 2, y: 7 }, { x: 13, y: 7 }], { color: ROOF })
// 窗户与门
paintRect(layer, canvas, { x: 6, y: 9 }, { x: 7, y: 10 }, { color: WINDOW, mode: 'fill' })
paintRect(layer, canvas, { x: 9, y: 12 }, { x: 10, y: 13 }, { color: NIGHT, mode: 'fill' })

// 移动选区内容：把窗户整体右移一格（源区域按契约清空为透明）
moveSelectionContent(layer, canvas, bounds(6, 9, 2, 2), 1, 0)
// 清空留下的透明洞用墙体补上，演示“移动 + 修补”这一常见组合
paintRect(layer, canvas, { x: 6, y: 9 }, { x: 6, y: 10 }, { color: WALL, mode: 'fill' })

// 合成与确定性哈希
const composite = compositeLayers([layer], doc.width, doc.height)
const palette: Array<[Pixel, string]> = [
  [NIGHT, '.'],
  [SKY, ' '],
  [WALL, '#'],
  [ROOF, '^'],
  [WINDOW, 'o'],
  [GROUND, '_'],
]

const rows: string[] = []
for (let y = 0; y < doc.height; y += 1) {
  let row = ''
  for (let x = 0; x < doc.width; x += 1) {
    const value = composite[y * doc.width + x]!
    const hit = palette.find(([color]) => color === value)
    row += hit ? hit[1] : '?'
  }
  rows.push(row)
}

console.log(rows.join('\n'))
console.log('')
console.log(`size: ${doc.width}x${doc.height}`)
console.log(`revision: ${doc.revision}`)
console.log(`composite hash: ${hashPixels(doc.width, doc.height, composite)}`)
console.log(`distinct pixels colors: ${new Set([...composite]).size}`)
