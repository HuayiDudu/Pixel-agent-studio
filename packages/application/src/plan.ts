import { DomainError, type Bounds } from '@pas/domain'

/**
 * 计划与任务：应用层编排概念（L3）。
 *
 * 计划不写像素，只是进度板；步骤状态由命令结果推导（PRD-F-005 / 开发文档 8）。
 * 它依赖 operationId，所以从领域层移到这里。
 */
export type PlanStepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'interrupted'

export interface PlanStep {
  readonly id: string
  readonly title: string
  readonly status: PlanStepStatus
  /** 与该步骤关联的命令序号，用于"按步骤撤销"。 */
  readonly operationIds: readonly string[]
  readonly failure?: string
}

export interface Plan {
  readonly id: string
  readonly goal: string
  readonly steps: readonly PlanStep[]
  readonly currentStepId: string | null
}

/** 任务状态：长任务必须拆成多个原子命令，指令之间检查中止与接管。 */
export type TaskStatus = 'running' | 'completed' | 'interrupted' | 'failed'

export interface TaskState {
  readonly taskId: string
  readonly documentId: string
  readonly status: TaskStatus
  readonly completedCommands: number
  readonly startedAt: number
  readonly error?: string
}

/** 计划校验：失败即 INVALID_ARGUMENT / LIMIT_EXCEEDED，由应用层负责调用。 */
export function validatePlan(plan: Plan): void {
  if (plan.steps.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '计划至少需要一个步骤')
  }
  const ids = new Set<string>()
  for (const step of plan.steps) {
    if (ids.has(step.id)) {
      throw new DomainError('INVALID_ARGUMENT', `计划步骤 ID 重复：${step.id}`)
    }
    ids.add(step.id)
  }
  if (plan.currentStepId !== null && !ids.has(plan.currentStepId)) {
    throw new DomainError('INVALID_ARGUMENT', `当前步骤不存在：${plan.currentStepId}`)
  }
}

/** 与文档无直接关系的辅助：把多个命令的变更区域合并（事件摘要用）。 */
export function mergeChangedBounds(items: readonly Bounds[]): Bounds | null {
  if (items.length === 0) return null
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const b of items) {
    if (b.width === 0 || b.height === 0) continue
    minX = Math.min(minX, b.x)
    minY = Math.min(minY, b.y)
    maxX = Math.max(maxX, b.x + b.width)
    maxY = Math.max(maxY, b.y + b.height)
  }
  if (maxX <= minX || maxY <= minY) return null
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}
