import { DomainError } from '@pas/domain'
import {
  validatePlan,
  type Plan,
  type PlanStep,
  type PlanStepStatus,
  type TaskState,
} from './plan.ts'

/**
 * 计划与任务的内存存储（L3）。
 *
 * 规则（M2.5）：
 * - 每个文档只保留**一个**当前计划；新计划替换旧的（旧的 operationIds 不再用于步骤撤销）；
 * - 计划不写像素、不产生 revision（计划不是文档状态），只发 `plan.changed`；
 * - 当前步骤会记录"该步骤执行期间提交的 operationId"，这是步骤级撤销的唯一依据；
 * - 计划与任务**不持久化**：重启后为空，步骤撤销因此只对当前进程内有效（已记入 README 的缺口）。
 */

export interface PlanStepInput {
  readonly id: string
  readonly title: string
  readonly status?: PlanStepStatus
}

export interface PlanUpdateInput {
  readonly planId: string
  readonly goal: string
  readonly steps: readonly PlanStepInput[]
  readonly currentStepId?: string | null
}

export interface PlanChangeNotice {
  readonly documentId: string
  readonly planId: string
  readonly stepId: string | null
  readonly status: PlanStepStatus
}

export class PlanStore {
  readonly #plans = new Map<string, Plan>()

  upsert(documentId: string, input: PlanUpdateInput): Plan {
    const previous = this.#plans.get(documentId)
    const carryOver = previous !== undefined && previous.id === input.planId ? previous : null
    const steps: PlanStep[] = input.steps.map((step) => {
      const prior = carryOver?.steps.find((item) => item.id === step.id)
      return {
        id: step.id,
        title: step.title,
        status: step.status ?? prior?.status ?? 'pending',
        // 同计划内更新（切步骤、改标题）不能丢掉已登记的命令，否则步骤撤销失效。
        operationIds: prior?.operationIds ?? [],
      }
    })
    const currentStepId = input.currentStepId ?? steps[0]?.id ?? null
    const plan: Plan = {
      id: input.planId,
      goal: input.goal,
      steps,
      currentStepId,
    }
    validatePlan(plan)
    this.#plans.set(documentId, plan)
    return plan
  }

  current(documentId: string): Plan | null {
    return this.#plans.get(documentId) ?? null
  }

  /** 把一条已提交命令登记到当前步骤；没有计划或没有当前步骤时静默忽略。 */
  appendOperation(documentId: string, operationId: string): Plan | null {
    const plan = this.#plans.get(documentId)
    if (!plan || plan.currentStepId === null) return null
    const steps = plan.steps.map((step) =>
      step.id === plan.currentStepId
        ? { ...step, operationIds: [...step.operationIds, operationId] }
        : step,
    )
    const next: Plan = { ...plan, steps }
    this.#plans.set(documentId, next)
    return next
  }

  /** 更新某一步的状态（由命令结果推导，不允许直接把像素状态塞进来）。 */
  setStepStatus(documentId: string, stepId: string, status: PlanStepStatus, failure?: string): Plan | null {
    const plan = this.#plans.get(documentId)
    if (!plan) return null
    if (!plan.steps.some((step) => step.id === stepId)) {
      throw new DomainError('INVALID_ARGUMENT', `计划步骤不存在：${stepId}`)
    }
    const steps = plan.steps.map((step) =>
      step.id === stepId
        ? { ...step, status, ...(failure === undefined ? {} : { failure }) }
        : step,
    )
    const currentStepId =
      status === 'completed' && plan.currentStepId === stepId
        ? (steps.find((step) => step.status === 'pending')?.id ?? null)
        : plan.currentStepId
    const next: Plan = { ...plan, steps, currentStepId }
    this.#plans.set(documentId, next)
    return next
  }

  /** 步骤级撤销的依据：该步骤记录过的 operationId（按提交顺序）。 */
  operationIdsOfStep(documentId: string, stepId: string): readonly string[] {
    const plan = this.#plans.get(documentId)
    if (!plan) return []
    const step = plan.steps.find((item) => item.id === stepId)
    if (!step) throw new DomainError('INVALID_ARGUMENT', `计划步骤不存在：${stepId}`)
    return step.operationIds
  }

  clear(documentId: string): void {
    this.#plans.delete(documentId)
  }
}

export class TaskStore {
  readonly #byDocument = new Map<string, TaskState>()

  start(documentId: string, taskId: string, at: number): TaskState {
    const task: TaskState = {
      taskId,
      documentId,
      status: 'running',
      completedCommands: 0,
      startedAt: at,
    }
    this.#byDocument.set(documentId, task)
    return task
  }

  current(documentId: string): TaskState | null {
    return this.#byDocument.get(documentId) ?? null
  }

  recordCommand(documentId: string): TaskState | null {
    const task = this.#byDocument.get(documentId)
    if (!task || task.status !== 'running') return null
    const next: TaskState = { ...task, completedCommands: task.completedCommands + 1 }
    this.#byDocument.set(documentId, next)
    return next
  }

  finish(documentId: string, status: TaskState['status'], error?: string): TaskState | null {
    const task = this.#byDocument.get(documentId)
    if (!task) return null
    const next: TaskState = {
      ...task,
      status,
      ...(error === undefined ? {} : { error }),
    }
    this.#byDocument.set(documentId, next)
    return next
  }

  clear(documentId: string): void {
    this.#byDocument.delete(documentId)
  }
}
