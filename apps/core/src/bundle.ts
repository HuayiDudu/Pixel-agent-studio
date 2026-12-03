import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mcpUrl, type CoreConfig } from './config.ts'

/**
 * DSH bundle 连接配置的生成（组合根的一部分）。
 *
 * 仓库提交的 `plugins/pas-mcp/cordis.patch.yml` 是**无凭据占位版**，保证干净仓库
 * 可以直接安装 bundle。`pnpm install`（prepare）、`pnpm setup` 与 `pnpm start`
 * 都会用本机 token/端口覆盖它；这些本地修改不应提交回仓库。
 * - 公开仓库里没有凭据（CI 会扫描 `pas-<36 hex>` 形态的 token）；
 * - token/端口变化后重新运行 setup 即可，不需要手改 YAML；
 * - 内容不变时不重写文件，避免 mtime 抖动导致插件无谓重载。
 */

export const BUNDLE_DIR = fileURLToPath(new URL('../../../plugins/pas-mcp/', import.meta.url))
export const TEMPLATE_FILE = path.join(BUNDLE_DIR, 'cordis.patch.yml.example')
export const PATCH_FILE = path.join(BUNDLE_DIR, 'cordis.patch.yml')

const URL_PLACEHOLDER = '__PAS_MCP_URL__'
const TOKEN_PLACEHOLDER = '__PAS_TOKEN__'

/** 纯函数：模板 → 真实补丁。替换用函数形式，避免 token 里的 `$` 被当成替换模式。 */
export function renderBundlePatch(template: string, config: Pick<CoreConfig, 'host' | 'port' | 'token'>): string {
  return template
    .replaceAll(URL_PLACEHOLDER, () => mcpUrl(config))
    .replaceAll(TOKEN_PLACEHOLDER, () => config.token)
}

export interface PatchWriteResult {
  readonly file: string
  readonly changed: boolean
}

/** 写入 bundle 补丁；内容未变化时不触碰文件。 */
export function writeBundlePatch(config: CoreConfig, bundleDir = BUNDLE_DIR): PatchWriteResult {
  const templateFile = path.join(bundleDir, 'cordis.patch.yml.example')
  if (!existsSync(templateFile)) {
    throw new Error(`缺少模板：${templateFile}`)
  }
  const template = readFileSync(templateFile, 'utf8')
  const text = renderBundlePatch(template, config)
  const file = path.join(bundleDir, 'cordis.patch.yml')
  const previous = existsSync(file) ? readFileSync(file, 'utf8') : null
  if (previous === text) return { file, changed: false }
  writeFileSync(file, text, 'utf8')
  return { file, changed: true }
}
