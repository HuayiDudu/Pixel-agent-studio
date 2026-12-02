import type { CommandResult } from './command.ts'

/**
 * 幂等表（L3）。
 *
 * 语义（开发文档 §5.3 / AC-09）：
 * - 同 operationId + 同参数 → 返回首次结果，不重复执行、不产生新版本；
 * - 同 operationId + 不同参数 → `IDEMPOTENT_MISMATCH`；
 * - 表有上限，按插入顺序淘汰最旧记录（首版单文档、命令量有限，不做持久化）。
 */
export const IDEMPOTENCY_LIMIT = 1024

export interface IdempotencyRecord {
  readonly fingerprint: string
  readonly result: CommandResult
}

/** 参数指纹：键排序后的稳定 JSON + FNV-1a 32。只用于比较，不作为安全哈希。 */
export function fingerprintPayload(payload: unknown): string {
  const text = stableStringify(payload)
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i) & 0xff
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${hash.toString(16).padStart(8, '0')}:${text.length}`
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
  }
  return 'null'
}

export class IdempotencyTable {
  readonly #limit: number
  readonly #records = new Map<string, IdempotencyRecord>()

  constructor(limit: number = IDEMPOTENCY_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError(`幂等表容量必须是正整数，收到 ${String(limit)}`)
    }
    this.#limit = limit
  }

  get size(): number {
    return this.#records.size
  }

  lookup(operationId: string): IdempotencyRecord | undefined {
    return this.#records.get(operationId)
  }

  remember(operationId: string, fingerprint: string, result: CommandResult): void {
    if (this.#records.size >= this.#limit) {
      const oldest = this.#records.keys().next()
      if (!oldest.done) this.#records.delete(oldest.value)
    }
    this.#records.set(operationId, { fingerprint, result })
  }

  clear(): void {
    this.#records.clear()
  }
}
