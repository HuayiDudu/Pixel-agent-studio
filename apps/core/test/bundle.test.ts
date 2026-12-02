import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parseConfig } from '../src/config.ts'
import { BUNDLE_DIR, renderBundlePatch, writeBundlePatch } from '../src/bundle.ts'

test('模板渲染：写入真实 MCP 地址与 token，且不残留占位符', () => {
  const template = readFileSync(path.join(BUNDLE_DIR, 'cordis.patch.yml.example'), 'utf8')
  const text = renderBundlePatch(template, { host: '127.0.0.1', port: 41234, token: 'pas-abc$&def' })
  assert.match(text, /url: http:\/\/127\.0\.0\.1:41234\/mcp/)
  assert.match(text, /Authorization: 'Bearer pas-abc\$&def'/)
  assert.doesNotMatch(text, /__PAS_(MCP_URL|TOKEN)__/)
})

test('写补丁是幂等的：内容不变时不再写文件', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pas-bundle-'))
  try {
    writeFileSync(
      path.join(dir, 'cordis.patch.yml.example'),
      readFileSync(path.join(BUNDLE_DIR, 'cordis.patch.yml.example'), 'utf8'),
    )
    const config = parseConfig(['--data-dir', path.join(dir, 'data')], {})
    const first = writeBundlePatch(config, dir)
    assert.equal(first.changed, true)
    assert.equal(first.file, path.join(dir, 'cordis.patch.yml'))
    const written = readFileSync(first.file, 'utf8')
    assert.match(written, new RegExp(`Bearer ${config.token}`))

    const second = writeBundlePatch(config, dir)
    assert.equal(second.changed, false)
    assert.equal(readFileSync(second.file, 'utf8'), written)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('缺少模板时给出明确错误', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pas-bundle-'))
  try {
    const config = parseConfig(['--data-dir', path.join(dir, 'data')], {})
    assert.throws(() => writeBundlePatch(config, dir), /缺少模板/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
