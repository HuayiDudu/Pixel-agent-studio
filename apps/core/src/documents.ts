import { randomBytes } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DomainError, type ActorIdentity, type Pixel } from '@pas/domain'
import { createDocumentService, type CreatedDocument, type DocumentService } from '@pas/application'
import { renderView } from '@pas/projection'

/**
 * 文档生命周期（组合根）。
 *
 * **不持久化**：文档只活在应用服务的内存会话里，关闭核心即丢失。
 * 保留画面的唯一方式是 `export_png`，把 PNG 写到调用方指定的目录
 * （通常是 Agent 的工作区）。
 */

export interface CreateDocumentInput {
  readonly width: number
  readonly height: number
  readonly actor: ActorIdentity
  readonly background?: Pixel
  readonly paletteColors?: readonly Pixel[]
  readonly layerName?: string
  readonly operationId?: string
}

/** 导出文件名里只保留安全字符，避免 documentId 参与路径穿越。 */
function safeFileStem(value: string): string {
  const stem = value.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '')
  return stem.slice(0, 96) || 'document'
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

export class DocumentManager {
  readonly #service: DocumentService

  constructor() {
    this.#service = createDocumentService()
  }

  get service(): DocumentService {
    return this.#service
  }

  async create(input: CreateDocumentInput): Promise<CreatedDocument> {
    return this.#service.create({
      operationId: input.operationId ?? `op_create_${Date.now().toString(36)}`,
      width: input.width,
      height: input.height,
      actor: input.actor,
      ...(input.background === undefined ? {} : { background: input.background }),
      ...(input.paletteColors === undefined ? {} : { palette: input.paletteColors }),
      ...(input.layerName === undefined ? {} : { layerName: input.layerName }),
    })
  }

  async close(documentId: string): Promise<void> {
    await this.#service.close(documentId)
  }

  /** 从当前文档渲染 1× PNG（供导出使用）。 */
  renderPng(documentId: string): { png: Uint8Array; revision: number } {
    const session = this.#service.session(documentId)
    const view = renderView(session.document, { scale: 1 })
    return { png: view.png, revision: session.document.revision }
  }

  /**
   * 把 PNG 写到指定目录。
   *
   * - 绝对路径原样使用；相对路径相对**核心进程的 cwd** 解析。
   * - 目录不存在会自动创建；先写临时文件再 rename，避免留下半张 PNG。
   * - 返回绝对路径（写日志用）。
   */
  async exportToDirectory(
    documentId: string,
    revision: number,
    png: Uint8Array,
    directory: string,
  ): Promise<string> {
    const trimmed = directory.trim()
    if (trimmed.length === 0) {
      throw new DomainError('INVALID_ARGUMENT', '导出需要 directory（PNG 写入目录）')
    }
    const resolved = path.isAbsolute(trimmed) ? trimmed : path.resolve(process.cwd(), trimmed)
    await mkdir(resolved, { recursive: true })
    const file = path.join(resolved, `${safeFileStem(documentId)}-rev${revision}-${timestamp()}.png`)
    const temp = `${file}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`
    try {
      await writeFile(temp, png)
      await rename(temp, file)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw new DomainError(
        'STORAGE_WRITE_FAILED',
        `导出 PNG 失败：${file}（${error instanceof Error ? error.message : String(error)}）`,
      )
    }
    return file
  }
}
