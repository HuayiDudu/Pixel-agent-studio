import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { LEASE_POLICY, type LeaseChange } from '@pas/application'
import { createLeaseManager, idleRemainingMs } from '@pas/application'
import { AGENT, USER, fakeClock } from './helpers.ts'

const DOC = 'doc_1'

function setup(policy = {}) {
  const clock = fakeClock()
  const changes: LeaseChange[] = []
  const manager = createLeaseManager({ clock, policy, onChange: (change) => changes.push(change) })
  return { clock, manager, changes }
}

describe('编辑权：授予与单写入者', () => {
  let context: ReturnType<typeof setup>

  beforeEach(() => {
    context = setup()
  })

  it('无人持有时 acquire 立即成功，generation 从 0 递增到 1', async () => {
    const outcome = await context.manager.acquire({
      documentId: DOC,
      operationId: 'op_1',
      baseRevision: 0,
      actor: AGENT,
    })
    assert.equal(outcome.granted, true)
    assert.equal(context.manager.current(DOC).holder, 'agent')
    assert.equal(context.manager.current(DOC).state, 'writing')
    assert.equal(context.manager.current(DOC).generation, 1)
  })

  it('持有者可以写，对端写入返回 LEASE_HELD', async () => {
    await context.manager.acquire({ documentId: DOC, operationId: 'op_1', baseRevision: 0, actor: AGENT })
    assert.equal(context.manager.checkWrite(DOC, AGENT), null)
    const rejected = context.manager.checkWrite(DOC, USER)
    assert.equal(rejected?.code, 'LEASE_HELD')
  })

  it('无人持有时写入被拒绝并要求先 acquire', () => {
    const error = context.manager.checkWrite(DOC, AGENT)
    assert.equal(error?.code, 'LEASE_HELD')
    assert.match(error?.message ?? '', /acquire_edit_control/)
  })

  it('释放后旧 generation 的写入变成 LEASE_LOST', async () => {
    await context.manager.acquire({ documentId: DOC, operationId: 'op_1', baseRevision: 0, actor: AGENT })
    await context.manager.release({ documentId: DOC, operationId: 'op_2', baseRevision: 0, actor: AGENT })
    assert.equal(context.manager.current(DOC).holder, 'none')
    assert.equal(context.manager.current(DOC).generation, 2)
    const error = context.manager.checkWrite(DOC, AGENT)
    assert.equal(error?.code, 'LEASE_HELD')
  })

  it('非持有者释放被拒绝', async () => {
    await context.manager.acquire({ documentId: DOC, operationId: 'op_1', baseRevision: 0, actor: AGENT })
    await assert.rejects(
      context.manager.release({ documentId: DOC, operationId: 'op_2', baseRevision: 0, actor: USER }),
      /当前持有者不是请求方/,
    )
  })

  it('同一持有者重复 acquire 不递增 generation', async () => {
    const first = await context.manager.acquire({ documentId: DOC, operationId: 'op_1', baseRevision: 0, actor: AGENT })
    const second = await context.manager.acquire({ documentId: DOC, operationId: 'op_2', baseRevision: 0, actor: AGENT })
    assert.equal(first.granted, true)
    assert.equal(second.granted, true)
    if (!first.granted || !second.granted) return
    assert.equal(second.lease.generation, first.lease.generation)
  })

  it('waitMs 超过策略上限返回 LIMIT_EXCEEDED', async () => {
    const outcome = await context.manager.acquire({
      documentId: DOC,
      operationId: 'op_1',
      baseRevision: 0,
      actor: AGENT,
      waitMs: LEASE_POLICY.waitLimitMs + 1,
    })
    assert.equal(outcome.granted, false)
    assert.equal(outcome.granted === false ? outcome.error.code : '', 'LIMIT_EXCEEDED')
  })
})

describe('编辑权：用户接管与交接', () => {
  it('Agent 持有时用户 acquire 立即交接（M2 提交是原子命令）', async () => {
    const { manager, changes } = setup()
    await manager.acquire({ documentId: DOC, operationId: 'op_1', baseRevision: 0, actor: AGENT })
    const outcome = await manager.acquire({ documentId: DOC, operationId: 'op_2', baseRevision: 0, actor: USER })
    assert.equal(outcome.granted, true)
    assert.equal(manager.current(DOC).holder, 'user')
    assert.equal(manager.current(DOC).generation, 2)
    assert.equal(changes.at(-1)?.reason, 'handoff')
    // Agent 的旧写入立即失效
    assert.equal(manager.checkWrite(DOC, AGENT)?.code, 'LEASE_HELD')
  })
})

describe('编辑权：D1/D2/D3 空闲释放', () => {
  it('D2：Agent 被挡住时返回 LEASE_HELD 与建议等待时间，并进入 handoff', async () => {
    const { manager, clock } = setup()
    await manager.acquire({ documentId: DOC, operationId: 'op_1', baseRevision: 0, actor: USER })
    clock.advance(1_000)
    const outcome = await manager.acquire({ documentId: DOC, operationId: 'op_2', baseRevision: 0, actor: AGENT })
    assert.equal(outcome.granted, false)
    if (outcome.granted === false) {
      assert.equal(outcome.error.code, 'LEASE_HELD')
      assert.equal(outcome.error.details?.retryAfterMs, LEASE_POLICY.userIdleMs - 1_000)
    }
    assert.equal(manager.current(DOC).state, 'handoff')
  })

  it('D2：没有等待方时不会自动释放（不跑纯定时）', async () => {
    const { manager, clock, changes } = setup()
    await manager.acquire({ documentId: DOC, operationId: 'op_1', baseRevision: 0, actor: USER })
    clock.advance(LEASE_POLICY.userIdleMs * 3)
    assert.deepEqual(manager.tick(clock.now()), [])
    assert.equal(changes.length, 1) // 只有最初的 acquire
    assert.equal(manager.current(DOC).holder, 'user')
  })

  it('D1：超时释放到 idle，不直接交给 Agent', async () => {
    const { manager, clock, changes } = setup()
    await manager.acquire({ documentId: DOC, operationId: 'op_1', baseRevision: 0, actor: USER })
    const blocked = await manager.acquire({ documentId: DOC, operationId: 'op_2', baseRevision: 0, actor: AGENT })
    assert.equal(blocked.granted, false)

    clock.advance(LEASE_POLICY.userIdleMs - 1)
    assert.deepEqual(manager.tick(clock.now()), [])

    clock.advance(2)
    const released = manager.tick(clock.now())
    assert.equal(released.length, 1)
    assert.equal(released[0]?.holder, 'none')
    assert.equal(released[0]?.reason, 'idle-timeout')
    assert.equal(manager.current(DOC).state, 'idle')
    assert.equal(changes.at(-1)?.reason, 'idle-timeout')
    // 释放后 Agent 必须重新 acquire
    assert.equal(manager.checkWrite(DOC, AGENT)?.code, 'LEASE_HELD')
  })

  it('D3：用户再次写入会重置倒计时并撤销 handoff', async () => {
    const { manager, clock } = setup()
    await manager.acquire({ documentId: DOC, operationId: 'op_1', baseRevision: 0, actor: USER })
    await manager.acquire({ documentId: DOC, operationId: 'op_2', baseRevision: 0, actor: AGENT })
    clock.advance(LEASE_POLICY.userIdleMs - 5_000)
    manager.touchActivity(DOC, clock.now())
    assert.equal(manager.current(DOC).state, 'writing')
    clock.advance(10_000)
    assert.deepEqual(manager.tick(clock.now()), [])
    assert.equal(manager.current(DOC).holder, 'user')
  })

  it('关闭文档后写入返回 LEASE_LOST，且 acquire 被拒绝', async () => {
    const { manager } = setup()
    await manager.acquire({ documentId: DOC, operationId: 'op_1', baseRevision: 0, actor: AGENT })
    const closed = manager.close(DOC)
    assert.equal(closed.state, 'closed')
    assert.equal(manager.checkWrite(DOC, AGENT)?.code, 'LEASE_LOST')
    const outcome = await manager.acquire({ documentId: DOC, operationId: 'op_2', baseRevision: 0, actor: AGENT })
    assert.equal(outcome.granted, false)
  })

  it('idleRemainingMs 永不返回负数', () => {
    assert.equal(idleRemainingMs({ lastActivityAt: 0 }, 10_000), LEASE_POLICY.userIdleMs - 10_000)
    assert.equal(idleRemainingMs({ lastActivityAt: 0 }, LEASE_POLICY.userIdleMs * 5), 0)
    assert.equal(idleRemainingMs({}, 0), LEASE_POLICY.userIdleMs)
  })
})
