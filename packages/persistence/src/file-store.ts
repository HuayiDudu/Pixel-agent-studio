import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { DomainError, type Revision } from '@pas/domain'
import type { JournalEntry, PersistedSnapshot, PersistencePort } from '@pas/application'
import {
  FORMAT_VERSION,
  decodeDocument,
  decodeJournalEntry,
  encodeDocument,
  encodeJournalEntry,
  type DecodedJournalEntry,
  type DocumentDto,
  type JournalEntryDto,
  type ManifestDto,
} from './codec.ts'

/**
 * 文件持久化（A1）。
 *
 * 目录布局（架构设计 §9）：
 * ```
 * <root>/<projectId>/manifest.json
 * <root>/<projectId>/snapshots/<revision>.json   完整快照
 * <root>/<projectId>/journal/<seq>.json          已提交命令（含重放信息）
 * ```
 *
 * 原子性：所有写入都先写临时文件、fsync、再 rename；rename 在同一目录内是原子的，
 * 因此读者永远看不到半份文件（AC-12 的磁盘故障路径建立在这个前提上）。
 */

export interface FilePersistenceOptions {
  readonly root: string
  readonly projectId: string
  /** 保留最近几份快照；超出的在成功写入后清理。 */
  readonly keepSnapshots?: number
  /** 是否对临时文件执行 fsync（默认 true；测试可关掉以加速）。 */
  readonly fsync?: boolean
  /** 快照写入后清理已被它覆盖的日志条目（默认 true，避免 journal 无限增长）。 */
  readonly compactJournal?: boolean
}

export interface ProjectPaths {
  readonly projectDir: string
  readonly snapshotsDir: string
  readonly journalDir: string
  readonly manifestPath: string
}

let tempCounter = 0

function wrapIoError(action: string, file: string, error: unknown): DomainError {
  const message = error instanceof Error ? error.message : String(error)
  return new DomainError('STORAGE_WRITE_FAILED', `${action}失败：${file}（${message}）`)
}

export class FilePersistence implements PersistencePort {
  readonly #options: Required<FilePersistenceOptions>
  readonly #paths: ProjectPaths

  constructor(options: FilePersistenceOptions) {
    this.#options = {
      keepSnapshots: 5,
      fsync: true,
      compactJournal: true,
      ...options,
    }
    const projectDir = path.join(options.root, options.projectId)
    this.#paths = {
      projectDir,
      snapshotsDir: path.join(projectDir, 'snapshots'),
      journalDir: path.join(projectDir, 'journal'),
      manifestPath: path.join(projectDir, 'manifest.json'),
    }
  }

  get paths(): ProjectPaths {
    return this.#paths
  }

  async #ensureDirs(): Promise<void> {
    try {
      await mkdir(this.#paths.snapshotsDir, { recursive: true })
      await mkdir(this.#paths.journalDir, { recursive: true })
    } catch (error) {
      throw wrapIoError('创建项目目录', this.#paths.projectDir, error)
    }
  }

  async #writeAtomic(file: string, data: string): Promise<void> {
    tempCounter += 1
    const temp = `${file}.tmp-${process.pid}-${tempCounter}`
    try {
      const handle = await open(temp, 'w')
      try {
        await handle.writeFile(data, 'utf8')
        if (this.#options.fsync) await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(temp, file)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw wrapIoError('写入文件', file, error)
    }
  }

  async #readJson<T>(file: string): Promise<T | null> {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return null
      throw wrapIoError('读取文件', file, error)
    }
    try {
      return JSON.parse(text) as T
    } catch {
      throw new DomainError('RECOVERY_REQUIRED', `文件不是合法 JSON，需要恢复：${file}`)
    }
  }

  async readManifest(): Promise<ManifestDto | null> {
    const manifest = await this.#readJson<ManifestDto>(this.#paths.manifestPath)
    if (manifest === null) return null
    if (manifest.formatVersion !== FORMAT_VERSION) {
      throw new DomainError('RECOVERY_REQUIRED', `不支持的项目格式版本：${manifest.formatVersion}`)
    }
    return manifest
  }

  async saveSnapshot(snapshot: PersistedSnapshot): Promise<void> {
    await this.#ensureDirs()
    const revision = snapshot.revision
    const file = path.join(this.#paths.snapshotsDir, `${revision}.json`)
    const dto = encodeDocument({ ...snapshot.document, revision })
    await this.#writeAtomic(file, `${JSON.stringify(dto)}\n`)

    const manifest: ManifestDto = {
      formatVersion: FORMAT_VERSION,
      projectId: this.#options.projectId,
      documentId: snapshot.document.id,
      revision,
      seq: snapshot.seq,
      savedAt: Date.now(),
    }
    await this.#writeAtomic(this.#paths.manifestPath, `${JSON.stringify(manifest)}\n`)
    await this.#pruneSnapshots(revision)
    await this.#pruneJournal(revision)
  }

  /** 快照覆盖到的日志条目已经没有重放价值，删除它以控制目录增长。 */
  async #pruneJournal(upToRevision: Revision): Promise<void> {
    if (!this.#options.compactJournal) return
    let files: string[]
    try {
      files = await readdir(this.#paths.journalDir)
    } catch {
      return
    }
    for (const name of files) {
      if (!name.endsWith('.json')) continue
      const file = path.join(this.#paths.journalDir, name)
      let revision: number | undefined
      try {
        const text = await readFile(file, 'utf8')
        revision = (JSON.parse(text) as { revision?: number }).revision
      } catch {
        // 损坏的日志留给恢复流程报 RECOVERY_REQUIRED，不在这里静默删除。
        continue
      }
      if (typeof revision === 'number' && revision <= upToRevision) {
        await rm(file, { force: true }).catch(() => undefined)
      }
    }
  }

  async #pruneSnapshots(currentRevision: Revision): Promise<void> {
    const keep = this.#options.keepSnapshots
    let files: string[]
    try {
      files = await readdir(this.#paths.snapshotsDir)
    } catch {
      return
    }
    const revisions = files
      .filter((name) => /^\d+\.json$/.test(name))
      .map((name) => ({ name, revision: Number.parseInt(name, 10) }))
      .sort((a, b) => b.revision - a.revision)
    for (const entry of revisions.slice(keep)) {
      if (entry.revision >= currentRevision) continue
      await rm(path.join(this.#paths.snapshotsDir, entry.name), { force: true }).catch(() => undefined)
    }
  }

  async appendJournal(entry: JournalEntry): Promise<void> {
    await this.#ensureDirs()
    const file = path.join(this.#paths.journalDir, `${String(entry.seq).padStart(8, '0')}.json`)
    await this.#writeAtomic(file, `${JSON.stringify(encodeJournalEntry(entry))}\n`)
  }

  async loadLatest(_projectId: string): Promise<PersistedSnapshot | null> {
    const manifest = await this.readManifest()
    if (manifest === null) return null
    const file = path.join(this.#paths.snapshotsDir, `${manifest.revision}.json`)
    const dto = await this.#readJson<DocumentDto>(file)
    if (dto === null) {
      throw new DomainError('RECOVERY_REQUIRED', `清单引用的快照不存在：${file}`)
    }
    const document = decodeDocument(dto)
    if (document.id !== manifest.documentId) {
      throw new DomainError('RECOVERY_REQUIRED', '快照与清单的 documentId 不一致')
    }
    return { document, revision: manifest.revision, seq: manifest.seq }
  }

  /** 读取快照之后的所有日志（按 seq 升序）。 */
  async loadJournalAfter(revision: Revision): Promise<DecodedJournalEntry[]> {
    let files: string[]
    try {
      files = await readdir(this.#paths.journalDir)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return []
      throw wrapIoError('读取日志目录', this.#paths.journalDir, error)
    }
    const entries: DecodedJournalEntry[] = []
    for (const name of files.filter((file) => file.endsWith('.json')).sort()) {
      const dto = await this.#readJson<JournalEntryDto>(path.join(this.#paths.journalDir, name))
      if (dto === null) continue
      const decoded = decodeJournalEntry(dto)
      if (decoded.revision > revision) entries.push(decoded)
    }
    return entries.sort((a, b) => a.seq - b.seq)
  }

  async journalSize(): Promise<number> {
    try {
      const files = await readdir(this.#paths.journalDir)
      return files.filter((file) => file.endsWith('.json')).length
    } catch {
      return 0
    }
  }

  async exists(): Promise<boolean> {
    try {
      const info = await stat(this.#paths.manifestPath)
      return info.isFile()
    } catch {
      return false
    }
  }
}
