import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DomainError } from '@pas/domain'
import { defaultDataDir, parseConfig } from '../src/config.ts'
import { ProjectManager } from '../src/project.ts'

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'pas-config-'))
}

test('数据布局：projects/exports/token 全部位于 dataDir 之下', async () => {
  const dir = await tempDir()
  try {
    const config = parseConfig(['--data-dir', dir], {})
    assert.equal(config.dataDir, path.resolve(dir))
    assert.equal(config.projectsDir, path.join(config.dataDir, 'projects'))
    assert.equal(config.exportsDir, path.join(config.dataDir, 'exports'))
    assert.equal(config.tokenFile, path.join(config.dataDir, '.pas-token'))
    assert.match(config.token, /^pas-[0-9a-f]{36}$/)

    // token 落盘后，再次解析必须复用同一个值（DSH 补丁与核心保持一致）。
    assert.equal(readFileSync(config.tokenFile, 'utf8').trim(), config.token)
    assert.equal(parseConfig(['--data-dir', dir], {}).token, config.token)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('PAS_TOKEN 覆盖文件里的 token，且不新建 token 文件', async () => {
  const dir = await tempDir()
  try {
    const config = parseConfig(['--data-dir', dir], { PAS_TOKEN: 'pas-from-env' })
    assert.equal(config.token, 'pas-from-env')
    assert.equal(existsSync(config.tokenFile), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('--workspace 是 --data-dir 的旧别名', async () => {
  const dir = await tempDir()
  try {
    assert.equal(parseConfig(['--workspace', dir], {}).dataDir, path.resolve(dir))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('只允许回环地址与合法端口', async () => {
  const dir = await tempDir()
  try {
    assert.throws(() => parseConfig(['--data-dir', dir, '--host', '0.0.0.0'], {}), /回环地址/)
    assert.throws(() => parseConfig(['--data-dir', dir, '--port', '70000'], {}), /端口非法/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('默认数据目录跟随平台，不落在 cwd', () => {
  if (process.platform === 'win32') {
    assert.equal(defaultDataDir({ LOCALAPPDATA: 'C:\\tmp\\local' }), path.join('C:\\tmp\\local', 'PixelAgentStudio'))
  } else if (process.platform === 'linux') {
    assert.equal(defaultDataDir({ XDG_DATA_HOME: '/tmp/xdg' }), path.join('/tmp/xdg', 'pixel-agent-studio'))
  }
  assert.notEqual(defaultDataDir({}), process.cwd())
})

test('projectId 参与目录名：拒绝路径穿越', async () => {
  const dir = await tempDir()
  try {
    const manager = new ProjectManager(parseConfig(['--data-dir', dir], {}))
    for (const bad of ['..', '.', '../evil', 'a/b', 'a\\b', '']) {
      assert.throws(
        () => manager.store(bad),
        (error: unknown) => error instanceof DomainError && error.code === 'INVALID_ARGUMENT',
        `应拒绝 projectId: ${JSON.stringify(bad)}`,
      )
    }
    assert.equal(manager.store('cabin_house').paths.projectDir, path.join(dir, 'projects', 'cabin_house'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('导出：相对目录以 dataDir 为基准，文件名安全且原子落盘', async () => {
  const dir = await tempDir()
  try {
    const manager = new ProjectManager(parseConfig(['--data-dir', dir], {}))
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    const file = await manager.exportToDirectory('../../evil id', 7, png, 'exports/demo')
    const expectedDir = path.join(dir, 'exports', 'demo')
    assert.equal(path.dirname(file), expectedDir)
    assert.match(path.basename(file), /^_\.\._evil_id-rev7-[\dTZ-]+\.png$/)
    assert.deepEqual([...readFileSync(file)], [...png])
    // 不留下临时文件
    assert.deepEqual((await readdir(expectedDir)).filter((name) => name.includes('.tmp-')), [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
