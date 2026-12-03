/**
 * 内置技能提供方：把本 bundle 里的像素画技能注册到 DSH 技能目录。
 *
 * 为什么是一个插件：DSH 的技能来自「提供方」（provider），随包提供的技能由插件调用
 * `ctx.skills.registerProvider(...)` 注册（官方 `@deepseek-ai/dsh-skill-badge` 就是这一形态）。
 * 注册表 `@deepseek-ai/dsh-skill`、本地发现 `dsh-skill-filesystem` 与面向模型的 `dsh-tool-skill`
 * 由 DSH 基础组合挂载，本插件只贡献内容。
 *
 * 约束：
 * - 不依赖 DSH 内部包（不在 bundle 的依赖树里），因此 rank 600 用字面量表达，
 *   与 `BUNDLED_SKILL_RANK` 一致；改名或调整排序时才需要跟着改。
 * - 正文每次加载时重新读盘，改 SKILL.md 不需要重启（注册表不缓存定义）。
 * - frontmatter 只解析本文件用到的三个标量键；解析失败直接抛错，让它在提供方列表阶段
 *   暴露成一次失败，而不是静默产出一个没有描述的坏条目。
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

/** 技能正文的位置；与 DSH 的 bundled 提供方同排（rank 600）。 */
const SKILL_FILE = new URL('../skills/pixel-art/SKILL.md', import.meta.url)
const RESOURCE_BASE = { kind: 'directory', path: fileURLToPath(new URL('../skills/pixel-art/', import.meta.url)) }
const PROVIDER = 'pas'
const RANK = 600
const INVOCATION = { modelInvocable: true, userInvocable: true }

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function unquote(value) {
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return value.slice(1, -1)
  }
  return value
}

/** 拆出 frontmatter 与正文；只认 `key: value` 单行标量。 */
export function parseSkillFile(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!match) throw new Error(`技能正文缺少 YAML frontmatter：${SKILL_FILE.href}`)
  const fields = Object.create(null)
  for (const raw of match[1].split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    fields[line.slice(0, colon).trim()] = unquote(line.slice(colon + 1).trim())
  }
  const name = fields.name
  const description = fields.description
  if (typeof name !== 'string' || name === '') throw new Error('技能 frontmatter 缺少 name')
  if (!SKILL_NAME.test(name)) throw new Error(`技能名不是 kebab-case：${name}`)
  if (typeof description !== 'string' || description === '') throw new Error('技能 frontmatter 缺少 description')
  const body = text.slice(match[0].length).replace(/^\r?\n+/, '')
  return {
    name,
    description,
    ...(typeof fields.whenToUse === 'string' && fields.whenToUse !== '' ? { whenToUse: fields.whenToUse } : {}),
    content: body,
  }
}

const provider = {
  name: PROVIDER,
  async list() {
    const parsed = parseSkillFile(await readFile(SKILL_FILE, 'utf8'))
    return [
      {
        name: parsed.name,
        description: parsed.description,
        ...(parsed.whenToUse === undefined ? {} : { whenToUse: parsed.whenToUse }),
        invocation: INVOCATION,
        provider: PROVIDER,
        source: 'bundled',
        resourceBase: RESOURCE_BASE,
        rank: RANK,
        locator: SKILL_FILE,
      },
    ]
  },
  async get() {
    const parsed = parseSkillFile(await readFile(SKILL_FILE, 'utf8'))
    return {
      name: parsed.name,
      description: parsed.description,
      ...(parsed.whenToUse === undefined ? {} : { whenToUse: parsed.whenToUse }),
      invocation: INVOCATION,
      provider: PROVIDER,
      source: 'bundled',
      resourceBase: RESOURCE_BASE,
      content: parsed.content,
    }
  },
}

/** Cordis 插件名。 */
export const name = 'pas-skill'
/** 技能注册表由 DSH 基础组合提供；没挂载时本插件不激活。 */
export const inject = ['skills']

/** 注册内置技能提供方。 */
export function apply(ctx) {
  ctx.skills.registerProvider(() => provider)
}
