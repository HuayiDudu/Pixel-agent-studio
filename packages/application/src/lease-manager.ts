import { type ActorIdentity, type MachineError, DomainError, machineError } from '@pas/domain'
import {
  LEASE_POLICY,
  type EditLease,
  type LeaseAcquireOutcome,
  type LeaseChange,
  type LeaseChangeReason,
  type LeaseHolder,
  type LeaseManager,
  type LeasePolicyOverride,
  type LeaseReleaseRequest,
  type LeaseRequest,
  type LeaseState,
} from './lease.ts'
import type { Clock } from './ports.ts'

/**
 * 编辑权实现（L3）。
 *
 * 三条已确认语义固化为行为：
 * - D1：空闲超时释放到 `idle`，**不**直接交给 Agent；
 * - D2：只有 Agent 的 acquire 被挡住时才启动倒计时（`on-demand`），
 *       用户任意写命令都会重置；纯视图操作不重置（由调用方只对写命令 touchActivity 保证）；
 * - D3：`lastActivityAt` 由 `touchActivity` 更新，时间来自注入的 Clock，不使用系统定时器，
 *       因此测试完全确定，且计时器不在浏览器里跑（PRD-N-005）。
 *
 * 为什么不用 setTimeout：倒计时的推进由 `tick(now)` 显式驱动（L1 的定时循环或下一次调用时），
 * 状态机本身保持纯函数式、可重放。M2 的提交是同步原子命令，所以"当前原子命令完成后交接"
 * 等价于"下一次写入前交接"。
 */

interface LeaseRecord {
  lease: EditLease
  /** 每个 actor 最后一次被授予的 generation；用于在不改 wire 契约的前提下检测 LEASE_LOST。 */
  grantedTo: Partial<Record<'user' | 'agent', number>>
  lastActivityAt: number
  /** Agent 的未满足请求：D2 的倒计时只在它存在时运行。 */
  pendingAgent?: { readonly requestId: string; readonly at: number }
}

export interface CreateLeaseManagerOptions {
  readonly clock: Clock
  /** 覆盖默认策略（仅用于测试或后续配置化）。 */
  readonly policy?: LeasePolicyOverride
  /** 租约变化回调：应用层在这里转成 `lease.changed` 事件。 */
  readonly onChange?: (change: LeaseChange) => void
}

export interface LeaseManagerImpl extends LeaseManager {
  /** 文档是否仍有租约记录（关闭后保留 CLOSED 状态用于解释错误）。 */
  has(documentId: string): boolean
}

export function createLeaseManager(options: CreateLeaseManagerOptions): LeaseManagerImpl {
  const { clock } = options
  const policy = { ...LEASE_POLICY, ...options.policy }
  const records = new Map<string, LeaseRecord>()

  const initial = (): LeaseRecord => ({
    lease: { holder: 'none', generation: 0, state: 'idle' },
    grantedTo: {},
    lastActivityAt: clock.now(),
  })

  function recordFor(documentId: string): LeaseRecord {
    const existing = records.get(documentId)
    if (existing) return existing
    const created = initial()
    records.set(documentId, created)
    return created
  }

  function publish(documentId: string, record: LeaseRecord, reason: LeaseChangeReason): LeaseChange {
    const change: LeaseChange = {
      documentId,
      holder: record.lease.holder,
      generation: record.lease.generation,
      state: record.lease.state,
      reason,
      lastActivityAt: record.lastActivityAt,
    }
    const withRequest = record.lease.requestId === undefined ? change : { ...change, requestId: record.lease.requestId }
    options.onChange?.(withRequest)
    return withRequest
  }

  function setLease(
    documentId: string,
    record: LeaseRecord,
    next: { holder: LeaseHolder; state: LeaseState; reason: LeaseChangeReason; requestId?: string },
  ): EditLease {
    record.lease = {
      holder: next.holder,
      generation: record.lease.generation + 1,
      state: next.state,
      lastActivityAt: record.lastActivityAt,
      reason: next.reason,
      ...(next.requestId === undefined ? {} : { requestId: next.requestId }),
    }
    if (next.holder !== 'none') {
      record.grantedTo[next.holder] = record.lease.generation
    }
    publish(documentId, record, next.reason)
    return record.lease
  }

  function remainingIdleMs(record: LeaseRecord, now: number): number {
    const elapsed = now - record.lastActivityAt
    return Math.max(0, policy.userIdleMs - elapsed)
  }

  return {
    has(documentId) {
      return records.has(documentId)
    },

    async acquire(request: LeaseRequest): Promise<LeaseAcquireOutcome> {
      const now = clock.now()
      const record = recordFor(request.documentId)
      const { holder, state } = record.lease
      const actorKind = request.actor.kind

      if (state === 'closed') {
        return {
          granted: false,
          error: machineError('LEASE_LOST', '文档已关闭，无法获取编辑权', { documentId: request.documentId }),
        }
      }
      if (request.waitMs !== undefined && request.waitMs > policy.waitLimitMs) {
        return {
          granted: false,
          error: machineError('LIMIT_EXCEEDED', 'waitMs 超过上限', {
            max: policy.waitLimitMs,
            requested: request.waitMs,
          }),
        }
      }
      if (actorKind === 'system') {
        return {
          granted: false,
          error: machineError('INVALID_ARGUMENT', 'system actor 不接受编辑权请求'),
        }
      }

      // 无人持有：直接授予。
      if (holder === 'none') {
        record.lastActivityAt = now
        record.pendingAgent = undefined
        const lease = setLease(request.documentId, record, {
          holder: actorKind,
          state: 'writing',
          reason: 'acquire',
          requestId: request.operationId,
        })
        return { granted: true, lease }
      }

      // 同一个人重复请求：幂等成功，不递增 generation。
      if (holder === actorKind) {
        record.lastActivityAt = actorKind === 'user' ? now : record.lastActivityAt
        if (record.lease.state === 'handoff' && actorKind === 'user') {
          // 用户回来继续写：撤回待交接状态。
          record.pendingAgent = undefined
          record.lease = { ...record.lease, state: 'writing', reason: 'acquire' }
        }
        return { granted: true, lease: record.lease }
      }

      // 用户持有、Agent 想写：D2 在这里启动倒计时，并返回 LEASE_HELD。
      if (holder === 'user') {
        if (record.pendingAgent === undefined) {
          record.pendingAgent = { requestId: request.operationId, at: now }
          record.lease = { ...record.lease, state: 'handoff', requestId: request.operationId, reason: 'handoff' }
          publish(request.documentId, record, 'handoff')
        }
        return {
          granted: false,
          error: machineError('LEASE_HELD', '用户正在编辑，等待空闲释放或用户交还', {
            holder: 'user',
            retryAfterMs: remainingIdleMs(record, now),
            idleTimeoutMs: policy.userIdleMs,
          }),
        }
      }

      // Agent 持有、用户想写：M2 的提交是同步原子命令，当前命令已提交，立即交接。
      record.lastActivityAt = now
      record.pendingAgent = undefined
      const lease = setLease(request.documentId, record, {
        holder: 'user',
        state: 'writing',
        reason: 'handoff',
        requestId: request.operationId,
      })
      return { granted: true, lease }
    },

    async release(request: LeaseReleaseRequest, reason?: LeaseChangeReason): Promise<EditLease> {
      const record = recordFor(request.documentId)
      const holder = record.lease.holder
      if (holder === 'none' || record.lease.state === 'closed') {
        return record.lease
      }
      if (holder !== request.actor.kind) {
        throw new DomainError('LEASE_HELD', '当前持有者不是请求方', { holder })
      }
      record.pendingAgent = undefined
      return setLease(request.documentId, record, {
        holder: 'none',
        state: 'idle',
        reason: reason ?? (holder === 'user' ? 'user-release' : 'agent-release'),
      })
    },

    current(documentId: string): EditLease {
      return recordFor(documentId).lease
    },

    checkWrite(documentId: string, actor: ActorIdentity): MachineError | null {
      const record = recordFor(documentId)
      const { holder, state, generation } = record.lease
      if (state === 'closed') {
        return machineError('LEASE_LOST', '文档已关闭：写入被拒绝', { documentId })
      }
      if (holder === 'none') {
        return machineError('LEASE_HELD', '当前无人持有编辑权，请先 acquire_edit_control', { documentId })
      }
      if (holder !== actor.kind) {
        return machineError('LEASE_HELD', '对端持有编辑权', { holder, documentId })
      }
      const granted = record.grantedTo[actor.kind]
      if (granted === undefined || granted !== generation) {
        return machineError('LEASE_LOST', '编辑权已失效（generation 过期），请重新获取', {
          holder,
          generation,
          granted,
        })
      }
      return null
    },

    touchActivity(documentId: string, at: number): void {
      const record = recordFor(documentId)
      record.lastActivityAt = at
      record.lease = { ...record.lease, lastActivityAt: at }
      if (record.lease.state === 'handoff') {
        // 用户又动了：倒计时重置，回到 writing。
        record.lease = { ...record.lease, state: 'writing' }
      }
    },

    tick(now: number): readonly LeaseChange[] {
      const changes: LeaseChange[] = []
      for (const [documentId, record] of records) {
        const { holder, state } = record.lease
        if (holder !== 'user' || state === 'closed') continue
        const pending = record.pendingAgent
        if (pending === undefined) continue
        // D2：只有存在等待方时才检查超时；纯定时的 'always' 模式留给后续配置。
        const expiresAt = record.lastActivityAt + policy.userIdleMs
        if (now < expiresAt) continue
        record.pendingAgent = undefined
        setLease(documentId, record, { holder: 'none', state: 'idle', reason: 'idle-timeout' })
        changes.push({
          documentId,
          holder: 'none',
          generation: record.lease.generation,
          state: 'idle',
          reason: 'idle-timeout',
          lastActivityAt: record.lastActivityAt,
        })
      }
      return changes
    },

    close(documentId: string): EditLease {
      const record = recordFor(documentId)
      const lease: EditLease = {
        holder: 'none',
        generation: record.lease.generation + 1,
        state: 'closed',
        reason: 'close',
        lastActivityAt: record.lastActivityAt,
      }
      record.lease = lease
      record.pendingAgent = undefined
      publish(documentId, record, 'close')
      return lease
    },
  }
}

/** 供测试与 UI 复用的"距离释放还有多久"计算（毫秒，永不返回负数）。 */
export function idleRemainingMs(record: { lastActivityAt?: number }, now: number): number {
  const last = record.lastActivityAt
  if (last === undefined) return LEASE_POLICY.userIdleMs
  const elapsed = Math.max(0, now - last)
  return Math.max(0, LEASE_POLICY.userIdleMs - elapsed)
}
