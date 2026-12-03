import { DomainError, isErrorCode, type MachineError, machineError } from '@pas/domain'

export {
  ERROR_CODES,
  isErrorCode,
  machineError,
  type ErrorCode,
  type MachineError,
} from '@pas/domain'

/**
 * 把任意异常收敛为稳定的 MachineError。
 *
 * 边界（MCP 工具、HTTP 路由）必须经过此函数：客户端依赖错误码做决策，
 * 不能看到内部堆栈或随语言变化的消息文本。
 *
 * zod 错误按结构识别而不是 `instanceof ZodError`：pnpm 的严格布局可能给
 * protocol 与边界各装一份 zod，跨实例的 instanceof 会失效，错误就会被误报成
 * INTERNAL_ERROR。`name` 与 `issues` 是 zod 的稳定形状。
 */
interface ZodLikeError {
  readonly name: string
  readonly issues: readonly { readonly path: readonly (string | number)[]; readonly message: string }[]
}

function isZodError(error: unknown): error is ZodLikeError {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { name?: unknown; issues?: unknown }
  return candidate.name === 'ZodError' && Array.isArray(candidate.issues)
}

/**
 * 已经是稳定错误形状时原样返回。
 *
 * 编辑权管理器把失败结果作为 `MachineError` 返回，边界层会直接交给本函数；
 * 若只认 `DomainError`，这类错误会被降级成 INTERNAL_ERROR「未知错误」，
 * 调用方就丢失了 LEASE_HELD / retryAfterMs 这类可决策信息。
 */
function isMachineError(error: unknown): error is MachineError {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { code?: unknown; message?: unknown }
  return typeof candidate.code === 'string' && isErrorCode(candidate.code) && typeof candidate.message === 'string'
}

export function normalizeError(error: unknown): MachineError {
  if (error instanceof DomainError) {
    return error.toMachineError()
  }
  if (isMachineError(error)) {
    return error
  }
  if (isZodError(error)) {
    return machineError('INVALID_ARGUMENT', '参数校验失败', {
      issues: error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    })
  }
  if (error instanceof Error) {
    return machineError('INTERNAL_ERROR', error.message.slice(0, 512))
  }
  return machineError('INTERNAL_ERROR', '未知错误', { value: String(error).slice(0, 128) })
}
