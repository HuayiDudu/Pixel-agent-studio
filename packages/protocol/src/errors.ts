import { DomainError, type MachineError, machineError } from '@pas/domain'
import { ZodError } from 'zod'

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
 */
export function normalizeError(error: unknown): MachineError {
  if (error instanceof DomainError) {
    return error.toMachineError()
  }
  if (error instanceof ZodError) {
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

/** 兼容旧命名，避免调用方依赖 domain 层实现细节。 */
export const toMachineError = normalizeError
