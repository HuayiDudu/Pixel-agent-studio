import { DomainError, type Bounds, type DocumentState, type Revision, type Selection } from '@pas/domain'
import type { DecodedJournalEntry } from './codec.ts'
import type { FilePersistence } from './file-store.ts'

/**
 * 崩溃恢复（A1 + L3 协作的纯函数部分）。
 *
 * 只做一件事：从"最近完整快照"出发，按 seq 顺序重放已提交日志的写入区域，
 * 并在重放前后校验版本连续性。任何不一致都抛 RECOVERY_REQUIRED 而不是猜测修复。
 *
 * 不覆盖的边界：日志被压缩/清理后留下空洞 → 需要人工介入（M3 的 compaction 再处理）。
 */

export interface RecoveryResult {
  readonly document: DocumentState
  readonly revision: Revision
  readonly seq: number
  readonly replayedEntries: number
}

function applySelection(document: DocumentState, selection: Selection): DocumentState {
  return { ...document, selection }
}

function writeRegion(
  document: DocumentState,
  layerId: string,
  bounds: Bounds,
  after: Uint32Array,
): DocumentState {
  const layerIndex = document.layers.findIndex((layer) => layer.id === layerId)
  if (layerIndex < 0) {
    throw new DomainError('RECOVERY_REQUIRED', `日志引用了不存在的图层：${layerId}`)
  }
  const source = document.layers[layerIndex]!
  if (
    bounds.x < 0 ||
    bounds.y < 0 ||
    bounds.x + bounds.width > document.width ||
    bounds.y + bounds.height > document.height
  ) {
    throw new DomainError('RECOVERY_REQUIRED', `日志中的区域超出画布：${JSON.stringify(bounds)}`)
  }
  if (after.length !== bounds.width * bounds.height) {
    throw new DomainError('RECOVERY_REQUIRED', '日志中的区域数据长度与边界不匹配')
  }
  const pixels = new Uint32Array(source.pixels)
  let cursor = 0
  for (let y = bounds.y; y < bounds.y + bounds.height; y += 1) {
    for (let x = bounds.x; x < bounds.x + bounds.width; x += 1) {
      pixels[y * document.width + x] = after[cursor]!
      cursor += 1
    }
  }
  const layers = [...document.layers]
  layers[layerIndex] = { ...source, pixels }
  return { ...document, layers }
}

function applyEntry(document: DocumentState, entry: DecodedJournalEntry): DocumentState {
  if (entry.document !== undefined) {
    if (entry.document.id !== document.id) {
      throw new DomainError('RECOVERY_REQUIRED', '日志中的文档 ID 与快照不一致')
    }
    return { ...entry.document, revision: entry.revision }
  }
  if (entry.change === undefined) {
    throw new DomainError('RECOVERY_REQUIRED', `已提交的日志缺少重放信息：seq ${entry.seq}`)
  }
  let next = document
  for (const region of entry.change.regions) {
    next = writeRegion(next, region.layerId, region.bounds, region.after)
  }
  if (entry.change.selection !== undefined) next = applySelection(next, entry.change.selection)
  return { ...next, revision: entry.revision }
}

export async function recoverProject(store: FilePersistence): Promise<RecoveryResult> {
  const snapshot = await store.loadLatest('')
  if (snapshot === null) {
    throw new DomainError('RECOVERY_REQUIRED', '项目没有可用快照')
  }
  const entries = await store.loadJournalAfter(snapshot.revision)
  let document = snapshot.document
  let revision = snapshot.revision
  let seq = snapshot.seq
  let replayed = 0

  for (const entry of entries) {
    if (!entry.committed) continue
    if (entry.revision !== revision + 1) {
      throw new DomainError('RECOVERY_REQUIRED', `日志版本不连续：期望 ${revision + 1}，实际 ${entry.revision}`, {
        expectedRevision: revision + 1,
        actualRevision: entry.revision,
        seq: entry.seq,
      })
    }
    if (entry.seq <= seq) {
      throw new DomainError('RECOVERY_REQUIRED', `日志序号未递增：seq ${entry.seq}`, {
        previousSeq: seq,
        actualSeq: entry.seq,
      })
    }
    document = applyEntry(document, entry)
    revision = entry.revision
    seq = entry.seq
    replayed += 1
  }

  return { document: { ...document, revision }, revision, seq, replayedEntries: replayed }
}
