import { MAX_WAIT_MS, type ActorIdentity, type MachineError } from '@pas/domain'

/**
 * 编辑权（租约）。状态属于应用层 L3：内核不知道谁在写，协议层只描述 wire 形状。
 *
 * 决策（2026-12-02，D1/D2）：
 * - D1 用户空闲超时后租约回到 `idle`，**不直接交给 Agent**，Agent 必须重新 acquire；
 * - D2 只在"有等待方（Agent 请求被挡住）"时才启动倒计时，而不是纯定时；
 * - D3 用户提交任意写命令（含 set_selection）才刷新活动时间，纯视图操作不算。
 */

export type LeaseHolder = 'user' | 'agent' | 'none'

export type LeaseState = 'idle' | 'writing' | 'handoff' | 'closed'

/** 租约变化原因，必须随 lease.changed 事件一起发出，便于 UI 与 Agent 解释"为什么换人了"。 */
export type LeaseChangeReason =
  | 'acquire'
  | 'user-release'
  | 'agent-release'
  | 'idle-timeout'
  | 'handoff'
  | 'cancel'
  | 'close'

export interface EditLease {
  readonly holder: LeaseHolder
  /** 每次持有者切换递增；旧持有者的写入因 generation 过期被拒绝。 */
  readonly generation: number
  readonly state: LeaseState
  readonly requestId?: string
  /** 持有者最后一次写操作的逻辑时间（毫秒，来自 Clock）。 */
  readonly lastActivityAt?: number
  readonly reason?: LeaseChangeReason
}

/** 编辑权策略常量。改这里等于改行为，不允许在实现里散落字面量。 */
export const LEASE_POLICY = {
  /** D2：按需倒计时（'on-demand'）；备选纯定时为 'always'。 */
  idleReleaseMode: 'on-demand',
  /** D3：用户空闲多久后释放（毫秒）。 */
  userIdleMs: 60_000,
  /** 释放前给 UI 的提示窗口（毫秒）。 */
  warningMs: 10_000,
  /** D1：释放目标恒为 idle。 */
  releaseTarget: 'idle',
  /** acquire 的 waitMs 上限（业务容量，不在 Schema 里判）。 */
  waitLimitMs: MAX_WAIT_MS,
} as const

export type IdleReleaseMode = typeof LEASE_POLICY.idleReleaseMode

/** 允许在组合根覆盖策略（测试或后续配置化），不允许在实现里写字面量。 */
export type LeasePolicyOverride = Partial<{
  idleReleaseMode: IdleReleaseMode
  userIdleMs: number
  warningMs: number
  releaseTarget: 'idle'
  waitLimitMs: number
}>

export interface LeaseRequest {
  readonly documentId: string
  readonly operationId: string
  readonly baseRevision: number
  readonly actor: ActorIdentity
  /** 等待对端释放的最长时间；上限由应用层用 LIMITS 校验。 */
  readonly waitMs?: number
}

export type LeaseAcquireOutcome =
  | { readonly granted: true; readonly lease: EditLease }
  | { readonly granted: false; readonly error: MachineError }

export interface LeaseReleaseRequest {
  readonly documentId: string
  readonly operationId: string
  readonly baseRevision: number
  readonly actor: ActorIdentity
}

/**
 * 编辑权状态机。实现必须满足：
 * - 任一时刻至多一个 holder（单写入者，ARC-03）；
 * - 交接只在当前原子命令提交完成后生效；
 * - 空闲释放必须走 `idle-timeout` 原因，并且释放到 `idle`。
 */
export interface LeaseManager {
  acquire(request: LeaseRequest): Promise<LeaseAcquireOutcome>
  release(request: LeaseReleaseRequest, reason?: LeaseChangeReason): Promise<EditLease>
  current(documentId: string): EditLease
  /**
   * 写入前的同步检查：返回 null 表示允许写，否则返回 MachineError（LEASE_HELD / LEASE_LOST）。
   *
   * 调用方不携带 generation：generation 由 acquire 时记录在每个 actor 名下，
   * 这样 wire 契约不必新增字段（信封仍是 documentId + operationId + baseRevision）。
   */
  checkWrite(documentId: string, actor: ActorIdentity): MachineError | null
  /** D3：用户提交写命令时刷新活动时间。 */
  touchActivity(documentId: string, at: number): void
  /** D2：按需倒计时推进；返回本次产生的租约变化（可能是空数组）。 */
  tick(now: number): readonly LeaseChange[]
  /** 文档关闭时强制释放，返回最终租约状态。 */
  close(documentId: string): EditLease
}

/** 租约变化记录：由应用层转成 `lease.changed` 事件。 */
export interface LeaseChange {
  readonly documentId: string
  readonly holder: LeaseHolder
  readonly generation: number
  readonly state: LeaseState
  readonly reason: LeaseChangeReason
  readonly requestId?: string
  readonly lastActivityAt?: number
}
