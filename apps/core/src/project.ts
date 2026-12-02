import { mkdir, readdir, writeFile } from 'node:fs/promises'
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
    return new FilePersistence({ root: path.join(this.#config.workspace, 'projects'), projectId })
  }

  projectOf(document: DocumentState): string {
    return this.#byDocument.get(document.id) ?? 'default'
  }

  async listProjects(): Promise<ProjectSummary[]> {
    const root = path.join(this.#config.workspace, 'projects')
    let entries: string[]
    try {
      entries = await readdir(root)
    } catch {
      return []
    }
    const summaries: ProjectSummary[] = []
    for (const projectId of entries) {
      try {
        const store = this.store(projectId)
        const manifest = await store.readManifest()
        summaries.push({ projectId, persistedRevision: manifest?.revision ?? null })
      } catch {
        summaries.push({ projectId, persistedRevision: null })
      }
    }
    return summaries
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
    const projectId = input.projectId ?? `project_${Date.now().toString(36)}`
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
    await this.store(projectId)
      .saveSnapshot({
        document: this.#service.session(created.documentId).snapshot(),
        revision: created.revision,
        seq: 0,
      })
      .catch(() => undefined)
    this.#service.session(created.documentId).markPersisted(created.revision)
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
    const file = await this.exportToDirectory(documentId, revision, png, this.defaultExportDirectory(projectId))
    return file
  }

  /** 默认导出目录：`<workspace>/projects/<projectId>/exports`。 */
  defaultExportDirectory(projectId: string): string {
    return path.join(this.#config.workspace, 'projects', projectId, 'exports')
  }

  /**
   * 导出到指定目录（用户在 Web 界面显式给出的路径）。
   *
   * 支持绝对路径与工作区相对路径；目录不存在会自动创建。这是**用户操作**的路径，
   * MCP 工具不给 agent 任意写盘口子（见 specs/m3-m4-mcp-and-ui.md）。
   */
  async exportToDirectory(
    documentId: string,
    revision: number,
    png: Uint8Array,
    directory: string,
  ): Promise<string> {
    const resolved = path.isAbsolute(directory) ? directory : path.join(this.#config.workspace, directory)
    await mkdir(resolved, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const file = path.join(resolved, `${documentId}-rev${revision}-${stamp}.png`)
    await writeFile(file, png)
    return file
  }

  /** 从当前文档渲染 1× PNG（供 REST 导出使用）。 */
  renderPng(documentId: string): { png: Uint8Array; revision: number } {
    const session = this.#service.session(documentId)
    const view = renderView(session.document, { scale: 1 })
    return { png: view.png, revision: session.document.revision }
  }
}
