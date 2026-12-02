import { type ActorIdentity, type Revision } from '@pas/domain'
import type { Clock, IdSource } from '@pas/application'

/** 可控时钟：租约与事件时间都从这里取，测试不依赖真实时间。 */
export interface FakeClock extends Clock {
  advance(ms: number): void
  set(value: number): void
}

export function fakeClock(start = 1_700_000_000_000): FakeClock {
  let now = start
  return {
    now: () => now,
    advance(ms) {
      now += ms
    },
    set(value) {
      now = value
    },
  }
}

/** 确定性 ID：便于断言与快照。 */
export function sequentialIds(): IdSource {
  let counter = 0
  return {
    next(prefix) {
      counter += 1
      return `${prefix}_${counter}`
    },
  }
}

export const AGENT: ActorIdentity = { kind: 'agent', id: 'mcp-connection-1' }
export const USER: ActorIdentity = { kind: 'user', id: 'web-session-1' }

export interface Envelope<P> {
  readonly documentId: string
  readonly operationId: string
  readonly baseRevision: Revision
  readonly payload: P
}

export function envelope<P>(documentId: string, operationId: string, baseRevision: Revision, payload: P): Envelope<P> {
  return { documentId, operationId, baseRevision, payload }
}
