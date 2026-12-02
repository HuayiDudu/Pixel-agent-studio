import { randomBytes } from 'node:crypto'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DomainError, type ActorIdentity, type DocumentState, type Pixel } from '@pas/domain'
import {
  createDocumentService,
  type CreatedDocument,
  type DocumentService,
  type SaveResult,
} from '@pas/application'
import { FilePersistence, recoverProject } from '@pas/persistence'
import { renderView } from '@pas/projection'
import type { CoreConfig } from './config.ts'

/**
 * 项目生命周期（组合根）。
 *
 * 负责把 A1（文件）、A2（投影）与 L3（服务）接起来；MCP 与 REST 都只调用这里暴露的用例，
 * 不直接碰文件系统。
 *
 * 目录约定（全部位于 `config.dataDir` 之下，默认不在仓库里）：
 * - `projects/<projectId>/{manifest.json,snapshots,journal}`：文档持久化；
 * - `exports/<projectId>/*.png`：MCP `export_png` 与 Web「导出」的默认落点。
 */

export interface ProjectSummary {
  readonly projectId: string
  readonly persistedRevision: number | null
}

export interface OpenedProject {
  readonly documentId: string
  readonly revision: number
  readonly projectId: string
}

/** projectId 会成为目录名，必须拒绝分隔符、`..` 与空值。 */
const PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function assertProjectId(projectId: string): string {
  if (!PROJECT_ID_PATTERN.test(projectId) || projectId === '.' || projectId === '..') {
    throw new DomainError('INVALID_ARGUMENT', `非法的 projectId：${projectId.slice(0, 64)}`)
  }
  return projectId
}

/** 导出文件名里只保留安全字符，避免 documentId 参与路径穿越。 */
function safeFileStem(value: string): string {
  const stem = value.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '')
  return stem.slice(0, 96) || 'document'
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

export class ProjectManager {
  readonly #config: CoreConfig
  readonly #service: DocumentService
  readonly #byDocument = new Map<string, string>()

  constructor(config: CoreConfig) {
    this.#config = config
    this.#service = createDocumentService({
      persistence: {
        saveSnapshot: async (snapshot) => {
          const projectId = this.projectOf(snapshot.document)
          const store = this.store(projectId)
          await store.saveSnapshot(snapshot)
        },
        appendJournal: async (entry) => {
          const projectId = this.#byDocument.get(entry.documentId ?? '') ?? 'default'
          await this.store(projectId).appendJournal(entry)
        },
        loadLatest: async (projectId) => this.store(projectId).loadLatest(projectId),
      },
    })
  }

  get service(): DocumentService {
    return this.#service
  }

  get config(): CoreConfig {
    return this.#config
  }

  store(projectId: string): FilePersistence {
    return new FilePersistence({ root: this.#config.projectsDir, projectId: assertProjectId(projectId) })
  }

  projectOf(document: DocumentState): string {
    return this.#byDocument.get(document.id) ?? 'default'
  }

  async listProjects(): Promise<ProjectSummary[]> {
    let entries
    try {
      entries = await readdir(this.#config.projectsDir, { withFileTypes: true })
    } catch {
      return []
    }
    const summaries: ProjectSummary[] = []
    for (const entry of entries) {
      // 只认目录：数据目录里可能散落用户/系统文件，不应被当成项目。
      if (!entry.isDirectory() || !PROJECT_ID_PATTERN.test(entry.name)) continue
      try {
        const manifest = await this.store(entry.name).readManifest()
        summaries.push({ projectId: entry.name, persistedRevision: manifest?.revision ?? null })
      } catch {
        summaries.push({ projectId: entry.name, persistedRevision: null })
      }
    }
    return summaries.sort((a, b) => a.projectId.localeCompare(b.projectId))
  }

  async create(input: {
    readonly projectId?: string
    readonly width: number
    readonly height: number
    readonly actor: ActorIdentity
    readonly background?: Pixel
    readonly paletteColors?: readonly Pixel[]
    readonly operationId?: string
  }): Promise<CreatedDocument & { projectId: string }> {
    // 每个文档必须有独立项目目录：否则多个 MCP 创建的文档会共用 default 并互相覆盖清单。
    const projectId = input.projectId === undefined
      ? `project_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
      : assertProjectId(input.projectId)
    const created = await this.#service.create({
      operationId: input.operationId ?? `op_create_${Date.now()}`,
      width: input.width,
      height: input.height,
      actor: input.actor,
      projectId,
      ...(input.background === undefined ? {} : { background: input.background }),
      ...(input.paletteColors === undefined ? {} : { palette: input.paletteColors }),
    })
    // 先登记映射再落盘：持久化适配器靠它把快照路由到正确的项目目录。
    this.#byDocument.set(created.documentId, projectId)
    try {
      await this.store(projectId).saveSnapshot({
        document: this.#service.session(created.documentId).snapshot(),
        revision: created.revision,
        seq: 0,
      })
      this.#service.session(created.documentId).markPersisted(created.revision)
    } catch {
      // 落盘失败时不谎报已保存：文档保持 dirty，后续 save 会再次尝试并返回 STORAGE_WRITE_FAILED。
    }
    return { ...created, projectId }
  }

  /** 打开项目：快照 + 日志重放 → 注册进服务。 */
  async open(projectId: string): Promise<OpenedProject> {
    const store = this.store(projectId)
    if (!(await store.exists())) {
      throw new DomainError('DOCUMENT_NOT_FOUND', `项目不存在：${projectId}`)
    }
    const recovered = await recoverProject(store)
    const session = this.#service.open(recovered.document)
    this.#byDocument.set(recovered.document.id, projectId)
    return { documentId: session.documentId, revision: recovered.revision, projectId }
  }

  async save(documentId: string): Promise<SaveResult> {
    const document = this.#service.session(documentId).document
    const projectId = this.projectOf(document)
    this.#byDocument.set(documentId, projectId)
    const result = await this.#service.save(documentId)
    return result
  }

  async close(documentId: string): Promise<void> {
    await this.#service.close(documentId)
    this.#byDocument.delete(documentId)
  }

  /** 把 MCP 边界生成的 PNG 写进项目的 exports/，返回文件路径。 */
  async writeExport(documentId: string, revision: number, png: Uint8Array): Promise<string> {
    const document = this.#service.session(documentId).document
    const projectId = this.projectOf(document)
    return this.exportToDirectory(documentId, revision, png, this.defaultExportDirectory(projectId))
  }

  /** 默认导出目录：`<dataDir>/exports/<projectId>`。 */
  defaultExportDirectory(projectId: string): string {
    return path.join(this.#config.exportsDir, assertProjectId(projectId))
  }

  /**
   * 导出到指定目录（用户在 Web 界面显式给出的路径）。
   *
   * 绝对路径原样使用；相对路径相对**数据目录**解析（例如 `exports/foo`）。
   * 目录不存在会自动创建。这是**用户操作**的路径，MCP 工具不给 agent 任意写盘口子
   * （见 specs/m3-m4-mcp-and-ui.md）。
   */
  async exportToDirectory(
    documentId: string,
    revision: number,
    png: Uint8Array,
    directory: string,
  ): Promise<string> {
    const resolved = path.isAbsolute(directory) ? directory : path.join(this.#config.dataDir, directory)
    await mkdir(resolved, { recursive: true })
    const file = path.join(resolved, `${safeFileStem(documentId)}-rev${revision}-${timestamp()}.png`)
    // 先写临时文件再 rename：避免用户在文件管理器里看到半张 PNG。
    const temp = `${file}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`
    try {
      await writeFile(temp, png)
      await rename(temp, file)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw error
    }
    return file
  }

  /** 从当前文档渲染 1× PNG（供 REST 导出使用）。 */
  renderPng(documentId: string): { png: Uint8Array; revision: number } {
    const session = this.#service.session(documentId)
    const view = renderView(session.document, { scale: 1 })
    return { png: view.png, revision: session.document.revision }
  }
}
