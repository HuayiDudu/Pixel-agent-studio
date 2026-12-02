import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { defaultDataDir, parseConfig } from '../src/config.ts'

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'pas-config-'))
}

test('磁盘上只保留 token：dataDir 下没有 projects/exports', async () => {
  const dir = await tempDir()
  try {
    const config = parseConfig(['--data-dir', dir], {})
    assert.equal(config.dataDir, path.resolve(dir))
    assert.equal(config.tokenFile, path.join(config.dataDir, '.pas-token'))
    assert.match(config.token, /^pas-[0-9a-f]{36}$/)
    assert.equal(readFileSync(config.tokenFile, 'utf8').trim(), config.token)
    // 再次解析复用同一个 token，保证 DSH 补丁与核心一致。
    assert.equal(parseConfig(['--data-dir', dir], {}).token, config.token)
    assert.equal(existsSync(path.join(dir, 'projects')), false)
    assert.equal(existsSync(path.join(dir, 'exports')), false)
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
