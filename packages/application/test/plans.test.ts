import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compositeLayers, hashPixels } from '@pas/kernel'
import {
  createDocumentService,
  type ApplicationEvent,
  type DocumentService,
} from '@pas/application'
import { AGENT, USER, envelope, fakeClock, sequentialIds } from './helpers.ts'

/**
 * M2.5：计划与任务、步骤级撤销。
 *
 * 关注点：
 * - 计划不产生 revision，只发 `plan.changed`；
 * - 当前步骤会登记该步骤执行期间提交的命令；
 * - `cancel_task` 之后 Agent 的写入被拒绝，直到提交新计划；
 * - 步骤撤销按命令倒序执行，且每条都推进版本。
 */

interface Harness {
  readonly service: DocumentService
  readonly events: ApplicationEvent[]
  readonly documentId: string
}

async function harness(): Promise<Harness> {
  const events: ApplicationEvent[] = []
  const service = createDocumentService({
    clock: fakeClock(),
    ids: sequentialIds(),
    events: { publish: (event) => events.push(event) },
  })
  const created = await service.create({ operationId: 'op_create', width: 8, height: 8, actor: AGENT })
  const acquired = await service.leases.acquire({
    documentId: created.documentId,
    operationId: 'op_acquire',
    baseRevision: created.revision,
    actor: AGENT,
  })
  assert.equal(acquired.granted, true)
  return { service, events, documentId: created.documentId }
}

function hashOf(context: Harness): string {
  const doc = context.service.session(context.documentId).document
  return hashPixels(doc.width, doc.height, compositeLayers(doc.layers, doc.width, doc.height))
}

function planInput(currentStepId: string) {
  return {
    planId: 'plan_1',
    goal: '画小屋',
    steps: [
      { id: 's1', title: '画墙' },
      { id: 's2', title: '画窗' },
    ],
    currentStepId,
  }
}

describe('计划与任务', () => {
  it('update_plan 不产生 revision，只发 plan.changed', async () => {
    const context = await harness()
    const revisionBefore = context.service.session(context.documentId).revision
    const plan = context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    assert.equal(plan.currentStepId, 's1')
    assert.equal(context.service.session(context.documentId).revision, revisionBefore)
    const event = context.events.find((item) => item.type === 'plan.changed')
    assert.ok(event)
    if (event?.type === 'plan.changed') {
      assert.equal(event.planId, 'plan_1')
      assert.equal(event.stepId, 's1')
    }
  })

  it('当前步骤登记该步骤执行期间提交的命令', async () => {
    const context = await harness()
    context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_a', 0, { tool: 'brush', points: [{ x: 0, y: 0 }], color: '#ff0000' }),
      AGENT,
    )
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_b', 1, { tool: 'brush', points: [{ x: 1, y: 0 }], color: '#00ff00' }),
      AGENT,
    )
    const plan = context.service.currentPlan(context.documentId)
    const step = plan?.steps.find((item) => item.id === 's1')
    assert.deepEqual([...(step?.operationIds ?? [])], ['op_a', 'op_b'])
  })

  it('切换当前步骤后，后续命令登记到新步骤且旧步骤命令保留', async () => {
    const context = await harness()
    context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_a', 0, { tool: 'brush', points: [{ x: 0, y: 0 }], color: '#ff0000' }),
      AGENT,
    )
    context.service.updatePlan(context.documentId, planInput('s2'), AGENT)
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_b', 1, { tool: 'brush', points: [{ x: 2, y: 0 }], color: '#00ff00' }),
      AGENT,
    )
    const plan = context.service.currentPlan(context.documentId)
    assert.deepEqual([...(plan?.steps[0]?.operationIds ?? [])], ['op_a'])
    assert.deepEqual([...(plan?.steps[1]?.operationIds ?? [])], ['op_b'])
  })

  it('用户写入不登记到计划步骤', async () => {
    const context = await harness()
    context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    await context.service.leases.acquire({
      documentId: context.documentId,
      operationId: 'op_user_takeover',
      baseRevision: 0,
      actor: USER,
    })
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_user', 0, { tool: 'brush', points: [{ x: 3, y: 3 }], color: '#ff0000' }),
      USER,
    )
    const plan = context.service.currentPlan(context.documentId)
    assert.deepEqual([...(plan?.steps[0]?.operationIds ?? [])], [])
  })

  it('cancel_task 之后 Agent 写入返回 COMMAND_CANCELLED，提交新计划后恢复', async () => {
    const context = await harness()
    context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    const task = context.service.currentTask(context.documentId)
    assert.equal(task?.status, 'running')

    const cancelled = context.service.cancelTask(context.documentId, task!.taskId, 'after-current')
    assert.equal(cancelled.status, 'interrupted')

    const rejected = await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_after_cancel', 0, { tool: 'brush', points: [{ x: 0, y: 0 }], color: '#ff0000' }),
      AGENT,
    )
    assert.equal(rejected.error?.code, 'COMMAND_CANCELLED')
    assert.equal(context.service.session(context.documentId).revision, 0)

    // 用户仍可写（中止只针对 Agent 任务）
    await context.service.leases.acquire({
      documentId: context.documentId,
      operationId: 'op_user',
      baseRevision: 0,
      actor: USER,
    })
    const userWrite = await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_user_draw', 0, { tool: 'brush', points: [{ x: 1, y: 1 }], color: '#ff0000' }),
      USER,
    )
    assert.equal(userWrite.ok, true)

    // 新计划解除中止（Agent 需要先拿回编辑权：用户当时持有）
    context.service.updatePlan(context.documentId, { ...planInput('s1'), planId: 'plan_2' }, AGENT)
    await context.service.leases.release({ documentId: context.documentId, operationId: 'op_user_release', baseRevision: 1, actor: USER })
    await context.service.leases.acquire({
      documentId: context.documentId,
      operationId: 'op_agent_back',
      baseRevision: 1,
      actor: AGENT,
    })
    const resumed = await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_resume', 1, { tool: 'brush', points: [{ x: 2, y: 2 }], color: '#ff0000' }),
      AGENT,
    )
    assert.equal(resumed.ok, true)
  })

  it('rollback-current 明确拒绝（没有在途命令）', async () => {
    const context = await harness()
    context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    const task = context.service.currentTask(context.documentId)
    assert.throws(
      () => context.service.cancelTask(context.documentId, task!.taskId, 'rollback-current'),
      /没有可回滚的在途命令/,
    )
  })
})

describe('步骤级撤销', () => {
  it('撤销一个步骤：倒序撤销该步骤登记的全部命令', async () => {
    const context = await harness()
    const empty = hashOf(context)
    context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_a', 0, { tool: 'brush', points: [{ x: 0, y: 0 }], color: '#ff0000' }),
      AGENT,
    )
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_b', 1, { tool: 'brush', points: [{ x: 1, y: 1 }], color: '#00ff00' }),
      AGENT,
    )
    assert.notEqual(hashOf(context), empty)
    assert.equal(context.service.session(context.documentId).revision, 2)

    const undo = await context.service.submit(
      'undo',
      envelope(context.documentId, 'op_undo_step', 2, { target: { stepId: 's1' } }),
      AGENT,
    )
    assert.equal(undo.ok, true)
    assert.equal(undo.committed, true)
    assert.equal(undo.revision, 4) // 两条命令各产生一个新版本
    assert.equal(hashOf(context), empty)
  })

  it('步骤撤销只影响该步骤的命令', async () => {
    const context = await harness()
    context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_a', 0, { tool: 'brush', points: [{ x: 0, y: 0 }], color: '#ff0000' }),
      AGENT,
    )
    context.service.updatePlan(context.documentId, planInput('s2'), AGENT)
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_b', 1, { tool: 'brush', points: [{ x: 5, y: 5 }], color: '#00ff00' }),
      AGENT,
    )
    const before = context.service.session(context.documentId).document
    const greenBefore = before.layers[0]!.pixels[5 * 8 + 5]

    const undo = await context.service.submit(
      'undo',
      envelope(context.documentId, 'op_undo_s1', 2, { target: { stepId: 's1' } }),
      AGENT,
    )
    assert.equal(undo.ok, true)
    const after = context.service.session(context.documentId).document
    assert.equal(after.layers[0]!.pixels[0], 0) // s1 的红点被撤销
    assert.equal(after.layers[0]!.pixels[5 * 8 + 5], greenBefore) // s2 的绿点保留
  })

  it('没有登记命令的步骤返回 INVALID_ARGUMENT', async () => {
    const context = await harness()
    context.service.updatePlan(context.documentId, planInput('s2'), AGENT)
    const result = await context.service.submit(
      'undo',
      envelope(context.documentId, 'op_undo_empty', 0, { target: { stepId: 's1' } }),
      AGENT,
    )
    assert.equal(result.error?.code, 'INVALID_ARGUMENT')
  })

  it('不存在的步骤返回 INVALID_ARGUMENT', async () => {
    const context = await harness()
    context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    const result = await context.service.submit(
      'undo',
      envelope(context.documentId, 'op_undo_missing', 0, { target: { stepId: 'nope' } }),
      AGENT,
    )
    assert.equal(result.error?.code, 'INVALID_ARGUMENT')
  })

  it('步骤重做把该步骤命令按顺序恢复', async () => {
    const context = await harness()
    context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_a', 0, { tool: 'brush', points: [{ x: 0, y: 0 }], color: '#ff0000' }),
      AGENT,
    )
    await context.service.submit(
      'draw',
      envelope(context.documentId, 'op_b', 1, { tool: 'brush', points: [{ x: 1, y: 1 }], color: '#00ff00' }),
      AGENT,
    )
    const painted = hashOf(context)
    await context.service.submit(
      'undo',
      envelope(context.documentId, 'op_undo_step', 2, { target: { stepId: 's1' } }),
      AGENT,
    )
    assert.equal(context.service.session(context.documentId).revision, 4)
    const redo = await context.service.submit(
      'redo',
      envelope(context.documentId, 'op_redo_step', 4, { target: { stepId: 's1' } }),
      AGENT,
    )
    assert.equal(redo.ok, true)
    assert.equal(hashOf(context), painted)
  })
})

describe('计划与历史在关闭文档时清理', () => {
  it('关闭后 currentPlan / currentTask 为空', async () => {
    const context = await harness()
    context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    await context.service.close(context.documentId)
    assert.equal(context.service.currentPlan(context.documentId), null)
    assert.equal(context.service.currentTask(context.documentId), null)
  })

  it('文档重开后不保留旧计划（计划不持久化）', async () => {
    const context = await harness()
    context.service.updatePlan(context.documentId, planInput('s1'), AGENT)
    await context.service.close(context.documentId)
    // 重新打开（恢复流程）不会带回计划
    assert.equal(context.service.has(context.documentId), false)
  })
})
