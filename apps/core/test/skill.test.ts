import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ERROR_CODES } from '@pas/domain'
import { TOOLS } from '@pas/protocol'

/**
 * 内置技能的自检。
 *
 * 技能正文是给人看也给模型读的文档，最容易在工具契约演进时悄悄过期：
 * 新增工具后正文没补、错误码改名后仍写旧值。这里把「正文必须覆盖的东西」
 * 钉在协议契约上，让漂移变成一条失败的测试，而不是上线后才发现的空描述。
 */

const BUNDLE_DIR = fileURLToPath(new URL('../../../plugins/pas-mcp/', import.meta.url))
const SKILL_FILE = path.join(BUNDLE_DIR, 'skills/pixel-art/SKILL.md')
const PROVIDER_FILE = path.join(BUNDLE_DIR, 'skill/index.js')

interface SkillModule {
  readonly name: string
  readonly inject: readonly string[]
  readonly apply: (ctx: { skills: { registerProvider: (factory: () => unknown) => void } }) => void
  readonly parseSkillFile: (text: string) => {
    readonly name: string
    readonly description: string
    readonly whenToUse?: string
    readonly content: string
  }
}

interface SkillProvider {
  readonly name: string
  readonly list: () => Promise<
    readonly {
      readonly name: string
      readonly description: string
      readonly whenToUse?: string
      readonly invocation: { readonly modelInvocable: boolean; readonly userInvocable: boolean }
      readonly provider: string
      readonly source: string
      readonly rank: number
      readonly resourceBase?: { readonly kind: string; readonly path: string }
    }[]
  >
  readonly get: (candidate: unknown) => Promise<{ readonly content: string; readonly name: string }>
}

async function loadSkill(): Promise<{ module: SkillModule; provider: SkillProvider }> {
  const module = (await import(pathToFileURL(PROVIDER_FILE).href)) as SkillModule
  let factory: (() => unknown) | undefined
  module.apply({ skills: { registerProvider: (next) => (factory = next) } })
  assert.notEqual(factory, undefined, 'apply 必须注册提供方')
  return { module, provider: factory!() as SkillProvider }
}

test('技能正文：frontmatter 合法，正文剥离干净', async () => {
  const text = readFileSync(SKILL_FILE, 'utf8')
  const { provider } = await loadSkill()
  const candidates = await provider.list()
  assert.equal(candidates.length, 1)

  const candidate = candidates[0]!
  assert.equal(candidate.name, 'pixel-art')
  assert.match(candidate.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, '技能名必须是 kebab-case')
  assert.ok(candidate.description.length > 0 && candidate.description.length <= 500, '描述长度必须在 1—500 之间')
  assert.equal(candidate.provider, 'pas')
  assert.equal(candidate.source, 'bundled')
  assert.equal(candidate.rank, 600, '与 bundled 提供方同排')
  assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true })
  assert.equal(path.resolve(candidate.resourceBase?.path ?? ''), path.join(BUNDLE_DIR, 'skills/pixel-art'))

  const definition = await provider.get(candidate)
  assert.equal(definition.name, candidate.name)
  assert.doesNotMatch(definition.content, /^---/, '正文不应带 frontmatter')
  assert.match(definition.content, /^# 像素画/, '正文应以标题开头')
  assert.ok(text.includes(candidate.description), '描述应来自正文的 frontmatter，而不是另写一份')
})

test('技能正文：frontmatter 缺失或非法时快速失败', async () => {
  const { module } = await loadSkill()
  assert.throws(() => module.parseSkillFile('# 没有 frontmatter\n'), /frontmatter/)
  assert.throws(() => module.parseSkillFile('---\nname: Bad_Name\ndescription: x\n---\n'), /kebab-case/)
  assert.throws(() => module.parseSkillFile('---\nname: ok\n---\n'), /description/)
  const parsed = module.parseSkillFile('---\nname: "quoted-name"\ndescription: \'带引号\'\n---\n正文\n')
  assert.equal(parsed.name, 'quoted-name')
  assert.equal(parsed.description, '带引号')
  assert.equal(parsed.content, '正文\n')
})

test('技能正文覆盖全部工具与错误码：契约变化时这条测试先失败', () => {
  const text = readFileSync(SKILL_FILE, 'utf8')
  for (const tool of TOOLS) {
    assert.ok(text.includes(`\`${tool.name}\``), `技能正文缺少工具：${tool.name}`)
  }
  for (const code of ERROR_CODES) {
    assert.ok(text.includes(`\`${code}\``), `技能正文缺少错误码：${code}`)
  }
  assert.ok(text.includes(`21 个`), '工具总数与契约不一致时更新正文')
  assert.equal(TOOLS.length, 21, '契约新增工具后，技能正文与本节数字都要同步')
  assert.equal(ERROR_CODES.length, 14, '错误码增减后，技能正文 §7 要同步')
})

test('bundle 清单与补丁都接入了技能提供方', () => {
  const manifest = JSON.parse(readFileSync(path.join(BUNDLE_DIR, 'package.json'), 'utf8')) as {
    exports?: Record<string, string>
    files?: string[]
  }
  assert.equal(manifest.exports?.['./skill'], './skill/index.js', '需要在 exports 暴露 ./skill')
  assert.ok(manifest.files?.includes('skill'), '交付清单应包含 skill 目录')
  assert.ok(manifest.files?.includes('skills'), '交付清单应包含 skills 目录')

  for (const name of ['cordis.patch.yml', 'cordis.patch.yml.example']) {
    const patch = readFileSync(path.join(BUNDLE_DIR, name), 'utf8')
    assert.match(patch, /id:\s*pas-skill/, `${name} 缺少技能条目`)
    assert.match(patch, /name:\s*'@local\/pas-mcp\/skill'/, `${name} 的技能条目指向不正确`)
    assert.doesNotMatch(patch, /assetRoot|__PAS_SKILL/, `${name} 不应依赖绝对路径占位符`)
  }
})
