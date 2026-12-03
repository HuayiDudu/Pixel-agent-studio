/**
 * 稳定错误码。定义在 domain 层，protocol 层只做协议映射与再导出，
 * 这样 kernel 可以返回强类型错误而不依赖 protocol（依赖方向见 dev/docs/specs/dependency-rules.md）。
 */
export const ERROR_CODES = [
  'INVALID_ARGUMENT',
  'DOCUMENT_NOT_FOUND',
  'REVISION_CONFLICT',
  'LEASE_HELD',
  'LEASE_LOST',
  'IDEMPOTENT_MISMATCH',
  'EVENT_GAP',
  'LIMIT_EXCEEDED',
  'COMMAND_CANCELLED',
  'SNAPSHOT_UNAVAILABLE',
  'VISUAL_UNSUPPORTED',
  'STORAGE_WRITE_FAILED',
  'RECOVERY_REQUIRED',
  'INTERNAL_ERROR',
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

export interface MachineError {
  readonly code: ErrorCode
  readonly message: string
  readonly details?: Readonly<Record<string, unknown>>
  /** 客户端是否可以安全地重试同一操作（同一 operationId）。 */
  readonly retryable?: boolean
}

const DEFAULT_RETRYABLE: Readonly<Record<ErrorCode, boolean>> = {
  INVALID_ARGUMENT: false,
  DOCUMENT_NOT_FOUND: false,
  REVISION_CONFLICT: true,
  LEASE_HELD: true,
  LEASE_LOST: false,
  IDEMPOTENT_MISMATCH: false,
  EVENT_GAP: false,
  LIMIT_EXCEEDED: false,
  COMMAND_CANCELLED: true,
  SNAPSHOT_UNAVAILABLE: true,
  VISUAL_UNSUPPORTED: false,
  STORAGE_WRITE_FAILED: true,
  RECOVERY_REQUIRED: false,
  INTERNAL_ERROR: false,
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value)
}

export function machineError(
  code: ErrorCode,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): MachineError {
  const error: MachineError = { code, message, retryable: DEFAULT_RETRYABLE[code] }
  return details === undefined ? error : { ...error, details }
}

/** 领域校验失败。携带稳定错误码，便于上层在边界处原样转换为 MachineError。 */
export class DomainError extends Error {
  readonly code: ErrorCode
  readonly details?: Readonly<Record<string, unknown>>

  constructor(code: ErrorCode, message: string, details?: Readonly<Record<string, unknown>>) {
    super(message)
    this.name = 'DomainError'
    this.code = code
    if (details !== undefined) this.details = details
  }

  toMachineError(): MachineError {
    return machineError(this.code, this.message, this.details)
  }
}

export function isDomainError(value: unknown): value is DomainError {
  return value instanceof DomainError
}
