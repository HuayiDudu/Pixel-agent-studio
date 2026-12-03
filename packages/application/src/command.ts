import type { Bounds, MachineError, Revision } from '@pas/domain'

/**
 * 命令信封与结果：**应用层契约**（L3），不是领域概念。
 *
 * 领域层只认识文档、图层、选区这些值对象；它不知道 operationId、版本号、
 * 编辑权。把这两个类型放在 application，正是为了阻止领域层"顺手"处理
 * 幂等与版本这类状态问题（见 dev/docs/specs/responsibility-and-errors.md §3 第 1 条）。
 */
export type OperationId = string

export interface CommandEnvelope<T> {
  readonly documentId: string
  readonly operationId: OperationId
  readonly baseRevision: Revision
  readonly payload: T
}

/**
 * 统一命令结果。
 *
 * `ok` 与 `committed` 正交：
 * - ok=false, committed=false：没有生效，可用同一 operationId 安全重试；
 * - ok=true,  committed=true ：已提交；
 * - ok=false, committed=true ：部分生效（例如计划步骤撤销中途失败）。
 */
export interface CommandResult {
  readonly ok: boolean
  readonly documentId: string
  readonly operationId: OperationId
  readonly committed: boolean
  readonly baseRevision?: Revision
  readonly revision?: Revision
  readonly changedBounds?: readonly Bounds[]
  readonly error?: MachineError
}

export interface CommandSuccessInput {
  readonly documentId: string
  readonly operationId: OperationId
  readonly baseRevision: Revision
  readonly revision: Revision
  readonly changedBounds?: readonly Bounds[]
  /** 无操作成功的命令（例如填充同色）用 false：ok 仍为 true，但没有产生版本。 */
  readonly committed?: boolean
}

export function commandSucceeded(input: CommandSuccessInput): CommandResult {
  const result: CommandResult = {
    ok: true,
    documentId: input.documentId,
    operationId: input.operationId,
    committed: input.committed ?? true,
    baseRevision: input.baseRevision,
    revision: input.revision,
  }
  return input.changedBounds === undefined ? result : { ...result, changedBounds: input.changedBounds }
}

export interface CommandFailureInput {
  readonly documentId: string
  readonly operationId: OperationId
  readonly error: MachineError
  readonly committed: boolean
  readonly baseRevision?: Revision
}

export function commandFailed(input: CommandFailureInput): CommandResult {
  const result: CommandResult = {
    ok: false,
    documentId: input.documentId,
    operationId: input.operationId,
    committed: input.committed,
    error: input.error,
  }
  return input.baseRevision === undefined ? result : { ...result, baseRevision: input.baseRevision }
}
