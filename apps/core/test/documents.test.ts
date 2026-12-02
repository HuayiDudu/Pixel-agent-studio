import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DomainError, type ActorIdentity } from '@pas/domain'
import { DocumentManager } from '../src/documents.ts'

const USER: ActorIdentity = { kind: 'user', id: 'test' }

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'pas-docs-'))
}

test('文档只在内存：close 后无法再访问', async () => {
  const manager = new DocumentManager()
  const created = await manager.create({ width: 8, height: 8, actor: USER })
  assert.equal(manager.service.has(created.documentId), true)
  assert.equal(manager.service.session(created.documentId).revision, 0)
  await manager.close(created.documentId)
  assert.equal(manager.service.has(created.documentId), false)
  assert.throws(
    () => manager.service.session(created.documentId),
    (error: unknown) => error instanceof DomainError && error.code === 'DOCUMENT_NOT_FOUND',
  )
})

test('导出必须给目录：空目录被拒绝', async () => {
  const manager = new DocumentManager()
  const created = await manager.create({ width: 4, height: 4, actor: USER })
  const { png, revision } = manager.renderPng(created.documentId)
  await assert.rejects(
    manager.exportToDirectory(created.documentId, revision, png, '   '),
    (error: unknown) => error instanceof DomainError && error.code === 'INVALID_ARGUMENT',
  )
})

test('导出写到指定目录：原子落盘、文件名安全、不留临时文件', async () => {
  const dir = await tempDir()
  const manager = new DocumentManager()
  try {
    const created = await manager.create({ width: 6, height: 5, actor: USER })
    const { png, revision } = manager.renderPng(created.documentId)
    const target = path.join(dir, 'agent-workspace')
    const file = await manager.exportToDirectory('../../weird id', revision, png, target)

    assert.equal(path.dirname(file), target)
    assert.match(path.basename(file), /^_\.\._weird_id-rev0-[\dTZ-]+\.png$/)
    const bytes = readFileSync(file)
    assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47])
    assert.deepEqual((await readdir(target)).filter((name) => name.includes('.tmp-')), [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('相对导出目录相对核心进程的 cwd 解析', async () => {
  const dir = await tempDir()
  const manager = new DocumentManager()
  const previous = process.cwd()
  try {
    process.chdir(dir)
    const created = await manager.create({ width: 3, height: 3, actor: USER })
    const { png, revision } = manager.renderPng(created.documentId)
    const file = await manager.exportToDirectory(created.documentId, revision, png, 'relative-out')
    assert.equal(path.dirname(file), path.join(dir, 'relative-out'))
    assert.ok(existsSync(file))
  } finally {
    process.chdir(previous)
    await rm(dir, { recursive: true, force: true })
  }
})
