import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bounds, machineError, type ActorIdentity } from '@pas/domain'
import {
  LEASE_POLICY,
  commandFailed,
  commandSucceeded,
  mergeChangedBounds,
  validatePlan,
  type Plan,
  type PlanStep,
} from '@pas/application'

const AGENT: ActorIdentity = { kind: 'agent', id: 'mcp-conn-1' }

function step(id: string, status: PlanStep['status'] = 'pending'): PlanStep {
  return { id, title: `步骤 ${id}`, status, operationIds: [] }
}

function plan(over: Partial<Plan> = {}): Plan {
  return { id: 'plan_1', goal: '画小屋', steps: [step('s1'), step('s2')], currentStepId: 's1', ...over }
}

describe('命令结果契约（应用层）', () => {
  it('成功结果带 committed 与新版本', () => {
    const ok = commandSucceeded({
      documentId: 'doc_1',
      operationId: 'op_1',
      baseRevision: 3,
      revision: 4,
      changedBounds: [bounds(0, 0, 1, 1)],
    })
    assert.equal(ok.ok, true)
    assert.equal(ok.committed, true)
    assert.equal(ok.revision, 4)
    assert.equal(ok.changedBounds?.length, 1)
  })

  it('失败结果未提交时可安全重试', () => {
    const failed = commandFailed({
      documentId: 'doc_1',
      operationId: 'op_2',
      committed: false,
      error: machineError('REVISION_CONFLICT', '版本过期'),
    })
    assert.equal(failed.ok, false)
    assert.equal(failed.committed, false)
    assert.equal(failed.error?.retryable, true)
  })

  it('部分生效时 ok 为 false 但 committed 为 true', () => {
    const partial = commandFailed({
      documentId: 'doc_1',
      operationId: 'op_3',
      committed: true,
      error: machineError('INTERNAL_ERROR', '步骤撤销中途失败'),
    })
    assert.equal(partial.ok, false)
    assert.equal(partial.committed, true)
  })

  it('actor 由连接身份提供，不进入 payload', () => {
    assert.equal(AGENT.kind, 'agent')
    // 类型层面：CommandEnvelope 没有 actor 字段
    const envelope = { documentId: 'doc_1', operationId: 'op_1', baseRevision: 0, payload: {} }
    assert.equal('actor' in envelope, false)
  })
})

describe('编辑权策略（D1 / D2 / D3 已定）', () => {
  it('D1：空闲释放目标固定为 idle', () => {
    assert.equal(LEASE_POLICY.releaseTarget, 'idle')
  })

  it('D2：按需倒计时，默认 60 秒，提前 10 秒提示', () => {
    assert.equal(LEASE_POLICY.idleReleaseMode, 'on-demand')
    assert.equal(LEASE_POLICY.userIdleMs, 60_000)
    assert.equal(LEASE_POLICY.warningMs, 10_000)
  })

  it('提示窗口必须短于空闲阈值', () => {
    assert.ok(LEASE_POLICY.warningMs < LEASE_POLICY.userIdleMs)
  })
})

describe('计划校验（应用层）', () => {
  it('接受合法计划', () => {
    assert.doesNotThrow(() => validatePlan(plan()))
  })

  it('步骤 ID 重复被拒绝', () => {
    assert.throws(() => validatePlan(plan({ steps: [step('s1'), step('s1')] })), /重复/)
  })

  it('当前步骤必须存在', () => {
    assert.throws(() => validatePlan(plan({ currentStepId: 'nope' })), /不存在/)
  })

  it('空计划被拒绝', () => {
    assert.throws(() => validatePlan(plan({ steps: [], currentStepId: null })), /至少需要一个步骤/)
  })
})

describe('变更区域合并', () => {
  it('合并多个区域为一个外接矩形', () => {
    const merged = mergeChangedBounds([bounds(1, 1, 2, 2), bounds(5, 4, 1, 1)])
    assert.deepEqual(merged, { x: 1, y: 1, width: 5, height: 4 })
  })

  it('空列表返回 null', () => {
    assert.equal(mergeChangedBounds([]), null)
  })
})
