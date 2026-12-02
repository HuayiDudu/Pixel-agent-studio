/** 文档版本号。每次写入（像素、图层、选区、调色板、语义节点）递增，纯 UI 视口不递增。 */
export type Revision = number

export function nextRevision(current: Revision): Revision {
  return current + 1
}

export function assertRevision(value: unknown): asserts value is Revision {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new TypeError(`revision 必须是非负整数，收到 ${String(value)}`)
  }
}
