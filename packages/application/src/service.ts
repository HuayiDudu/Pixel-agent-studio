import {
  DomainError,
  createDocument,
  isDomainError,
  machineError,
  type ActorIdentity,
  type DocumentState,
  type MachineError,
  type Pixel,
} from '@pas/domain'
import {
  commandFailed,
  commandSucceeded,
  type CommandEnvelope,
  type CommandResult,
} from './command.ts'
import { fingerprintPayload } from './idempotency.ts'
import type { EffectiveChange } from './changes.ts'
import type { JournalEntry, Clock, EventSink, IdSource, PersistencePort, ApplicationEvent } from './ports.ts'
import type { HistoryEntry } from './history.ts'
import { DocumentSession } from './session.ts'
import { createLeaseManager, type LeaseManagerImpl } from './lease-manager.ts'
import type { LeaseChange, LeasePolicyOverride } from './lease.ts'
import { EventLog, type EventPage } from './event-log.ts'
import { PlanStore, TaskStore, type PlanUpdateInput } from './plans.ts'
import type { Plan, TaskState } from './plan.ts'
import { buildCommandRegistry, findCommand, type CommandRegistry } from './commands/registry.ts'
import type { CommandContext, CommandExecution } from './commands/types.ts'

/**
 * 应用服务（L3 组合根）：单文档会话注册表 + 唯一写入入口。
 *
 * 一次 submit 的固定顺序（开发文档 §5.3，幂等重放被有意提前）：
 *   取会话 → 幂等重放 → baseRevision → 编辑权 → 处理器（领域/内核校验）→ 提交版本
 *   → 记历史 → 发事件 → 落日志
 *
 * 稳定性保证：
 * - 同一文档的 submit 通过 Promise 队列串行（单写入者，ARC-03）；
 * - 失败一律返回 CommandResult（`committed:false`），不向 L1 抛裸异常；
 * - 只有 `committed:true` 的写入才可能改变 revision。
 */

export interface DocumentServiceOptions {
  readonly clock?: Clock
  readonly ids?: IdSource
  readonly persistence?: PersistencePort
  readonly events?: EventSink
  readonly registry?: CommandRegistry
  readonly leasePolicy?: LeasePolicyOverride
  readonly historyLimit?: number
}

export interface CreateDocumentRequest {
  readonly operationId: string
  readonly width: number
  readonly height: number
  readonly background?: Pixel
  readonly palette?: readonly Pixel[]
  readonly layerName?: string
  readonly projectId?: string
  readonly actor: ActorIdentity
}

export interface CreatedDocument {
  readonly documentId: string
  readonly revision: number
  readonly width: number
  readonly height: number
}

export interface SaveResult {
  readonly documentId: string
  readonly persistedRevision: number
}

export interface DocumentService {
  /**
   * 唯一写入入口（ARC-02）。
   *
   * `command` 是路由用的命令名（与 MCP 工具名一致），**不在** payload 里：
   * payload 是业务参数，命令名是元数据，混在一起会让 draw 的 `tool` 与命令名打架。
   */
  submit(command: string, envelope: CommandEnvelope<unknown>, actor: ActorIdentity): Promise<CommandResult>
  create(request: CreateDocumentRequest): Promise<CreatedDocument>
  /** 注册已存在的文档（恢复流程用）。 */
  open(document: DocumentState): DocumentSession
  session(documentId: string): DocumentSession
  has(documentId: string): boolean
  save(documentId: string): Promise<SaveResult>
  close(documentId: string): Promise<void>
  /** 项目 id → 文档 id（open_document 与恢复流程用）。 */
  findByProject(projectId: string): string | undefined
  /** 计划：替换/更新当前计划，并清除任务中止标记。 */
  updatePlan(documentId: string, input: PlanUpdateInput, actor: ActorIdentity): Plan
  currentPlan(documentId: string): Plan | null
  /** 任务：开始 / 中止（after-current 语义）/ 完成。 */
  startTask(documentId: string, taskId: string): TaskState
  cancelTask(documentId: string, taskId: string, mode: 'after-current' | 'rollback-current'): TaskState
  completeTask(documentId: string): TaskState | null
  currentTask(documentId: string): TaskState | null
  /** 推进编辑权空闲倒计时（L1 定时调用），返回产生的租约变化。 */
  tick(now?: number): readonly LeaseChange[]
  /** 读取增量事件（get_events 的数据源）。 */
  events(documentId: string, afterSeq: number, limit: number): EventPage
  latestEventSeq(documentId: string): number
  readonly leases: LeaseManagerImpl
  readonly documents: readonly string[]
}

const SYSTEM_CLOCK: Clock = { now: () => Date.now() }

function defaultIdSource(): IdSource {
  let counter = 0
  return {
    next(prefix) {
      counter += 1
      const random = Math.floor(Math.random() * 0x100000000)
        .toString(16)
        .padStart(8, '0')
      return `${prefix}_${random}${counter.toString(16)}`
    },
  }
}

export function toMachineError(error: unknown): MachineError {
  if (isDomainError(error)) return error.toMachineError()
  if (error instanceof Error) return machineError('INTERNAL_ERROR', error.message.slice(0, 512))
  return machineError('INTERNAL_ERROR', '未知错误')
}

/**
 * 持久化失败的归类：端口之外的异常（磁盘满、权限、断电模拟）一律算存储失败，
 * 因为错误归属矩阵规定 STORAGE_WRITE_FAILED 只可能来自存储边界（§2）。
 */
export function toStorageError(error: unknown): MachineError {
  if (isDomainError(error)) return error.toMachineError()
  const message = error instanceof Error ? error.message : String(error)
  return machineError('STORAGE_WRITE_FAILED', message.slice(0, 512))
}

export function createDocumentService(options: DocumentServiceOptions = {}): DocumentService {
  const clock = options.clock ?? SYSTEM_CLOCK
  const ids = options.ids ?? defaultIdSource()
  const events = options.events
  const persistence = options.persistence
  const registry = options.registry ?? buildCommandRegistry()
  const sessions = new Map<string, DocumentSession>()
  const byProject = new Map<string, string>()
  const queues = new Map<string, Promise<unknown>>()
  const plans = new PlanStore()
  const tasks = new TaskStore()
  /** 被 cancel_task 中止的任务：在提交新计划前拒绝 Agent 的后续写入（PRD-F-006）。 */
  const cancelled = new Map<string, string>()
  const log = new EventLog()

  const leases: LeaseManagerImpl = createLeaseManager({
    clock,
    ...(options.leasePolicy === undefined ? {} : { policy: options.leasePolicy }),
    onChange: (change) => publishLease(change),
  })

  /**
   * 事件统一出口：先写内存事件日志（get_events 的来源），再转发给订阅者。
   *
   * 没有事件序号的事件（租约、计划、任务、持久化）在这里分配一个，
   * 保证 `afterSeq` 游标对所有事件类型都单调可靠。
   */
  function publish(event: ApplicationEvent): void {
    const seq =
      'seq' in event && typeof (event as { seq?: unknown }).seq === 'number'
        ? (event as { seq: number }).seq
        : (sessions.get(event.documentId)?.nextSeq() ?? 0)
    log.append(event.documentId, seq, event)
    events?.publish(event)
  }

  function publishLease(change: LeaseChange): void {
    publish({
      type: 'lease.changed',
      documentId: change.documentId,
      holder: change.holder,
      generation: change.generation,
      state: change.state,
      ...(change.reason === undefined ? {} : { reason: change.reason }),
      ...(change.requestId === undefined ? {} : { requestId: change.requestId }),
    })
  }

  function requireSession(documentId: string): DocumentSession {
    const session = sessions.get(documentId)
    if (!session) {
      throw new DomainError('DOCUMENT_NOT_FOUND', `文档未打开：${documentId}`, { documentId })
    }
    return session
  }

  /** 同一文档串行执行，保证"任一时刻只有一个写入者"。 */
  function serial<T>(documentId: string, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(documentId) ?? Promise.resolve()
    const next = previous.then(task, task)
    queues.set(
      documentId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    )
    return next
  }

  /** 结构性命令的 effect 引用处理器构造的文档；提交后以会话里含新 revision 的最终文档为准。 */
  function journalChange(execution: CommandExecution, session: DocumentSession): EffectiveChange | undefined {
    const effect = execution.effect
    if (effect === null) return undefined
    return effect.kind === 'document' ? { kind: 'document', document: session.document } : effect
  }

  async function persistJournal(entry: JournalEntry): Promise<MachineError | null> {
    if (!persistence) return null
    try {
      await persistence.appendJournal(entry)
      return null
    } catch (error) {
      return toStorageError(error)
    }
  }

  function emitEvents(
    session: DocumentSession,
    seq: number,
    revision: number,
    operationId: string,
    actor: ActorIdentity,
    execution: CommandExecution,
  ): void {
    publish({
      type: 'document.changed',
      documentId: session.documentId,
      seq,
      revision,
      operationId,
      actor: actor.kind,
      changedBounds: execution.changedBounds,
    })
    const history = execution.history
    if (history === null) return
    if (history.kind === 'pixels') {
      if (history.selectionAfter === undefined) return
      publish({
        type: 'selection.changed',
        documentId: session.documentId,
        seq: session.nextSeq(),
        revision,
        bounds: history.selectionAfter.bounds ?? null,
      })
      return
    }
    if (history.before.selection !== history.after.selection) {
      publish({
        type: 'selection.changed',
        documentId: session.documentId,
        seq: session.nextSeq(),
        revision,
        bounds: history.after.selection.bounds ?? null,
      })
    }
  }

  async function execute(
    commandName: string,
    envelope: CommandEnvelope<unknown>,
    actor: ActorIdentity,
  ): Promise<CommandResult> {
    const session = sessions.get(envelope.documentId)!
    const { documentId, operationId, baseRevision } = envelope
    const fingerprint = `${commandName}:${fingerprintPayload(envelope.payload)}`

    // 1) 幂等重放：同 ID 同参数返回首次结果（AC-09）。
    const replay = session.idempotency.lookup(operationId)
    if (replay) {
      return replay.fingerprint === fingerprint
        ? replay.result
        : commandFailed({
            documentId,
            operationId,
            committed: false,
            error: machineError('IDEMPOTENT_MISMATCH', '同一 operationId 携带了不同参数'),
          })
    }

    // 2) 版本检查：过期拒绝，不自动覆盖。
    if (baseRevision !== session.revision) {
      return commandFailed({
        documentId,
        operationId,
        committed: false,
        baseRevision,
        error: machineError('REVISION_CONFLICT', `baseRevision 已过期：文档当前版本 ${session.revision}`, {
          currentRevision: session.revision,
          requestedBaseRevision: baseRevision,
        }),
      })
    }

    // 3) 编辑权：单写入者。
    const leaseError = leases.checkWrite(documentId, actor)
    if (leaseError) {
      return commandFailed({ documentId, operationId, committed: false, baseRevision, error: leaseError })
    }

    const command = findCommand(registry, commandName)
    if (!command) {
      return commandFailed({
        documentId,
        operationId,
        committed: false,
        baseRevision,
        error: machineError('INVALID_ARGUMENT', `未知命令：${commandName}`, {
          available: [...registry.keys()],
        }),
      })
    }

    // D3：写命令才刷新活动时间（纯视图操作走不到这里）。
    leases.touchActivity(documentId, clock.now())

    // 任务中止后，Agent 的后续写入被拒绝，直到提交新计划（PRD-F-006）。
    const cancelledTaskId = cancelled.get(documentId)
    if (cancelledTaskId !== undefined && actor.kind === 'agent') {
      return commandFailed({
        documentId,
        operationId,
        committed: false,
        baseRevision,
        error: machineError('COMMAND_CANCELLED', '任务已中止；提交新计划后可继续', {
          taskId: cancelledTaskId,
        }),
      })
    }

    // 步骤级撤销 / 重做：按步骤记录的命令倒序执行，每条提交都会推进版本。
    if (commandName === 'undo' || commandName === 'redo') {
      const target = (envelope.payload as { target?: { stepId?: unknown } }).target
      if (target !== undefined && typeof target.stepId === 'string') {
        return executeStepHistory(commandName, envelope, actor, fingerprint)
      }
    }

    const context: CommandContext = {
      session,
      document: session.document,
      actor,
      operationId,
      baseRevision,
      now: clock.now(),
      ids,
    }

    let execution: CommandExecution
    try {
      execution = (command.handler as unknown as (ctx: CommandContext, p: unknown) => CommandExecution)(
        context,
        envelope.payload,
      )
    } catch (error) {
      return commandFailed({
        documentId,
        operationId,
        committed: false,
        baseRevision,
        error: toMachineError(error),
      })
    }

    // 4) 无操作：ok=true、committed=false，不产生版本也不发事件。
    if (!execution.committed) {
      const result = commandSucceeded({
        documentId,
        operationId,
        baseRevision,
        revision: session.revision,
        committed: false,
      })
      session.idempotency.remember(operationId, fingerprint, result)
      return result
    }

    // 5) 提交（版本、历史、事件、日志）；见 commitExecution。
    const finalResult = await commitExecution({
      session,
      commandName,
      operationId,
      actor,
      baseRevision,
      execution,
      registerInPlan: commandName !== 'undo' && commandName !== 'redo',
    })

    session.idempotency.remember(operationId, fingerprint, finalResult)
    return finalResult
  }

  /** 提交一次执行结果：版本 + 历史 + 事件 + 日志。主路径与步骤撤销共用。 */
  async function commitExecution(input: {
    readonly session: DocumentSession
    readonly commandName: string
    readonly operationId: string
    readonly actor: ActorIdentity
    readonly baseRevision: number
    readonly execution: CommandExecution
    /** 步骤撤销会一次提交多条，日志里的 operationId 需要区分（默认用命令自己的）。 */
    readonly journalOperationId?: string
    /** 撤销/重做本身不是步骤的工作量，不登记进计划步骤（否则步骤撤销会自我引用）。 */
    readonly registerInPlan?: boolean
  }): Promise<CommandResult> {
    const { session, commandName, operationId, actor, baseRevision, execution } = input
    const documentId = session.documentId

    const committedDocument: DocumentState = {
      ...(execution.document ?? session.document),
      revision: session.nextRevision(),
    }
    session.commit(committedDocument)
    const revision = session.revision
    // seq 与 revision 分离：每条已提交命令至少占一个事件序号，即使没有订阅者。
    const seq = session.nextSeq()

    if (execution.history !== null) {
      const entry: HistoryEntry = {
        operationId,
        tool: commandName,
        actor,
        baseRevision,
        revision,
        changedBounds: execution.changedBounds,
        change: execution.history,
        undone: false,
      }
      session.rememberHistory(entry)
    }

    // 计划步骤关联：只有已提交的写命令才计入当前步骤（步骤撤销的依据）。
    if (input.registerInPlan !== false && actor.kind === 'agent') {
      const plan = plans.appendOperation(documentId, operationId)
      if (plan !== null) {
        publish({
          type: 'plan.changed',
          documentId,
          planId: plan.id,
          stepId: plan.currentStepId,
          status: plan.steps.find((step) => step.id === plan.currentStepId)?.status ?? 'pending',
          revision,
        })
      }
      tasks.recordCommand(documentId)
    }

    const result = commandSucceeded({
      documentId,
      operationId,
      baseRevision,
      revision,
      changedBounds: execution.changedBounds,
    })

    // 事件先发：UI 看到的状态与内存一致；持久化失败不回滚。
    emitEvents(session, seq, revision, operationId, actor, execution)

    // 日志：失败不回滚已提交状态，返回 committed:true + STORAGE_WRITE_FAILED（AC-12）。
    const change = journalChange(execution, session)
    const storageError = await persistJournal({
      documentId,
      seq,
      revision,
      operationId: input.journalOperationId ?? operationId,
      committed: true,
      actor: actor.kind,
      tool: commandName,
      changedBounds: execution.changedBounds,
      ...(change === undefined ? {} : { change }),
    })
    return storageError === null ? result : { ...result, ok: false, error: storageError }
  }

  /**
   * 步骤级撤销 / 重做：按步骤记录的命令倒序逐条执行。
   *
   * 部分失败时返回 `committed:true + ok:false`，并在 details 里给出已完成与剩余目标，
   * 不把部分恢复描述为全部成功（AC-10）。
   */
  async function executeStepHistory(
    commandName: 'undo' | 'redo',
    envelope: CommandEnvelope<unknown>,
    actor: ActorIdentity,
    fingerprint: string,
  ): Promise<CommandResult> {
    const { documentId, operationId, baseRevision } = envelope
    const session = sessions.get(documentId)!
    const target = (envelope.payload as { target?: { stepId?: string } }).target
    const stepId = target?.stepId ?? ''
    let operationIds: readonly string[]
    try {
      operationIds = plans.operationIdsOfStep(documentId, stepId)
    } catch (error) {
      return commandFailed({
        documentId,
        operationId,
        committed: false,
        baseRevision,
        error: toMachineError(error),
      })
    }
    if (operationIds.length === 0) {
      return commandFailed({
        documentId,
        operationId,
        committed: false,
        baseRevision,
        error: machineError('INVALID_ARGUMENT', `计划步骤没有可${commandName === 'undo' ? '撤销' : '重做'}的命令：${stepId}`),
      })
    }
    const command = findCommand(registry, commandName)!
    const ordered = [...operationIds].reverse()
    const completed: string[] = []
    const remaining: string[] = []
    let revision = session.revision

    for (let index = 0; index < ordered.length; index += 1) {
      const targetOperationId = ordered[index]!
      const context: CommandContext = {
        session,
        document: session.document,
        actor,
        operationId,
        baseRevision: session.revision,
        now: clock.now(),
        ids,
      }
      try {
        const execution = (command.handler as unknown as (ctx: CommandContext, p: unknown) => CommandExecution)(
          context,
          { target: { operationId: targetOperationId } },
        )
        const committed = await commitExecution({
          session,
          commandName,
          operationId,
          actor,
          baseRevision: session.revision,
          execution,
          journalOperationId: `${operationId}#${index + 1}`,
          registerInPlan: false,
        })
        if (!committed.ok) {
          remaining.push(...ordered.slice(index))
          return commandFailed({
            documentId,
            operationId,
            committed: true,
            error: machineError('STORAGE_WRITE_FAILED', '步骤撤销过程中写入日志失败', {
              completedUndoOperations: completed,
              remainingUndoOperations: remaining,
            }),
          })
        }
        revision = committed.revision ?? revision
        completed.push(targetOperationId)
      } catch (error) {
        remaining.push(...ordered.slice(index))
        const machine = toMachineError(error)
        return commandFailed({
          documentId,
          operationId,
          committed: completed.length > 0,
          error: machineError(machine.code, machine.message, {
            ...machine.details,
            completedUndoOperations: completed,
            remainingUndoOperations: remaining,
          }),
        })
      }
      session.idempotency.remember(operationId, fingerprint, commandSucceeded({
        documentId,
        operationId,
        baseRevision,
        revision,
      }))
    }

    const result = commandSucceeded({
      documentId,
      operationId,
      baseRevision,
      revision,
      committed: true,
    })
    session.idempotency.remember(operationId, fingerprint, result)
    return result
  }

  return {
    async submit(command, envelope, actor) {
      if (!sessions.has(envelope.documentId)) {
        return commandFailed({
          documentId: envelope.documentId,
          operationId: envelope.operationId,
          committed: false,
          error: machineError('DOCUMENT_NOT_FOUND', `文档未打开：${envelope.documentId}`),
        })
      }
      return serial(envelope.documentId, () => execute(command, envelope, actor))
    },

    async create(request: CreateDocumentRequest): Promise<CreatedDocument> {
      const documentId = ids.next('doc')
      const document = createDocument({
        id: documentId,
        width: request.width,
        height: request.height,
        ...(request.background === undefined ? {} : { background: request.background }),
        ...(request.palette === undefined ? {} : { paletteColors: request.palette }),
        ...(request.layerName === undefined ? {} : { layerName: request.layerName }),
      })
      const session = new DocumentSession(document, {
        ...(options.historyLimit === undefined ? {} : { history: { limit: options.historyLimit } }),
      })
      sessions.set(documentId, session)
      if (request.projectId !== undefined) byProject.set(request.projectId, documentId)
      // 首次落盘由调用方（组合根）负责：只有它知道这个文档属于哪个项目目录。
      // 服务层在这里 save 会因"文档→项目"映射尚未建立而写进错误的项目。
      return { documentId, revision: session.revision, width: document.width, height: document.height }
    },

    open(document: DocumentState): DocumentSession {
      const session = new DocumentSession(document)
      sessions.set(document.id, session)
      return session
    },

    session(documentId: string): DocumentSession {
      return requireSession(documentId)
    },

    has(documentId: string): boolean {
      return sessions.has(documentId)
    },

    /** 项目 id → 文档 id（open_document / 恢复用）。 */
    findByProject(projectId: string): string | undefined {
      return byProject.get(projectId)
    },

    async save(documentId: string): Promise<SaveResult> {
      const session = requireSession(documentId)
      if (!persistence) {
        throw new DomainError('STORAGE_WRITE_FAILED', '未配置持久化端口')
      }
      try {
        await persistence.saveSnapshot({
          document: session.snapshot(),
          revision: session.revision,
          seq: session.seq,
        })
      } catch (error) {
        const machine = toStorageError(error)
        publish({
          type: 'persistence.changed',
          documentId,
          persistedRevision: session.persistedRevision,
          error: machine,
        })
        throw new DomainError(machine.code, machine.message, machine.details)
      }
      session.markPersisted(session.revision)
      publish({ type: 'persistence.changed', documentId, persistedRevision: session.revision })
      return { documentId, persistedRevision: session.revision }
    },

    async close(documentId: string): Promise<void> {
      const session = sessions.get(documentId)
      if (!session) return
      leases.close(documentId)
      if (persistence && session.isDirty) {
        try {
          await persistence.saveSnapshot({
            document: session.snapshot(),
            revision: session.revision,
            seq: session.seq,
          })
          session.markPersisted(session.revision)
        } catch {
          // 关闭时的最终保存失败：错误通过事件暴露，不阻断关闭。
          publish({
            type: 'persistence.changed',
            documentId,
            persistedRevision: session.persistedRevision,
            error: machineError('STORAGE_WRITE_FAILED', '关闭文档时的最终保存失败'),
          })
        }
      }
      session.dispose()
      sessions.delete(documentId)
      queues.delete(documentId)
      plans.clear(documentId)
      tasks.clear(documentId)
      cancelled.delete(documentId)
      log.clear(documentId)
    },

    tick(now?: number): readonly LeaseChange[] {
      return leases.tick(now ?? clock.now())
    },

    events(documentId: string, afterSeq: number, limit: number): EventPage {
      return log.read(documentId, afterSeq, limit)
    },

    latestEventSeq(documentId: string): number {
      return log.latestSeq(documentId)
    },

    updatePlan(documentId: string, input: PlanUpdateInput, _actor: ActorIdentity): Plan {
      const session = requireSession(documentId)
      const plan = plans.upsert(documentId, input)
      cancelled.delete(documentId)
      if (tasks.current(documentId) === null) {
        tasks.start(documentId, `task_${plan.id}`, clock.now())
      }
      publish({
        type: 'plan.changed',
        documentId,
        planId: plan.id,
        stepId: plan.currentStepId,
        status: plan.steps.find((step) => step.id === plan.currentStepId)?.status ?? 'pending',
        revision: session.revision,
      })
      return plan
    },

    currentPlan(documentId: string): Plan | null {
      return plans.current(documentId)
    },

    startTask(documentId: string, taskId: string): TaskState {
      requireSession(documentId)
      const task = tasks.start(documentId, taskId, clock.now())
      publish({ type: 'task.updated', documentId, taskId: task.taskId, status: task.status, completedCommands: 0 })
      return task
    },

    cancelTask(documentId: string, taskId: string, mode: 'after-current' | 'rollback-current'): TaskState {
      requireSession(documentId)
      if (mode === 'rollback-current') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          '没有可回滚的在途命令（M2 的提交是同步原子命令）；请使用 after-current',
        )
      }
      const current = tasks.current(documentId)
      if (current === null || current.taskId !== taskId) {
        throw new DomainError('INVALID_ARGUMENT', `任务不存在或不是当前任务：${taskId}`)
      }
      const task = tasks.finish(documentId, 'interrupted')
      cancelled.set(documentId, taskId)
      if (task !== null) {
        publish({
          type: 'task.updated',
          documentId,
          taskId: task.taskId,
          status: task.status,
          completedCommands: task.completedCommands,
        })
      }
      return task!
    },

    completeTask(documentId: string): TaskState | null {
      const task = tasks.finish(documentId, 'completed')
      if (task !== null) {
        publish({
          type: 'task.updated',
          documentId,
          taskId: task.taskId,
          status: task.status,
          completedCommands: task.completedCommands,
        })
      }
      return task
    },

    currentTask(documentId: string): TaskState | null {
      return tasks.current(documentId)
    },

    leases,

    get documents(): readonly string[] {
      return [...sessions.keys()]
    },
  }
}
