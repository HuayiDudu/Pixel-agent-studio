import {
  DomainError,
  activeLayer,
  type Bounds,
  type DocumentState,
  type Layer,
  type SemanticNode,
  type Selection,
} from '@pas/domain'
import { colorStats } from './stats.ts'

/**
 * Agent 感知树（A2 的结构投影）。
 *
 * 硬规则（架构 §7.2 / DEC-07）：
 * - 分 `editor` 与 `scene` 两个命名空间；
 * - 节点只表达"内核已知事实"：文档、图层、选区、调色板、**显式命名**的对象；
 * - 绝不从像素推断"房子""人物"这类语义；
 * - `actions` 只引用工具名，节点文本不执行任何东西。
 */

export type NodeRole = 'editor' | 'scene' | 'layer' | 'palette' | 'selection' | 'object' | 'region' | 'lease'

export interface PerceptionNode {
  readonly id: string
  readonly kind: string
  readonly name: string
  readonly role: NodeRole
  readonly bounds?: Bounds
  readonly state: Readonly<Record<string, unknown>>
  readonly actions?: readonly string[]
  readonly children?: readonly PerceptionNode[]
}

export interface PerceptionTree {
  readonly roots: readonly ('editor' | 'scene')[]
  readonly nodes: readonly PerceptionNode[]
  readonly truncated: boolean
}

export interface LeaseSnapshot {
  readonly holder: 'user' | 'agent' | 'none'
  readonly state: string
  readonly generation: number
}

export interface TreeOptions {
  /** 最大深度（1—12），默认 4。 */
  readonly depth?: number
  readonly includeEditor?: boolean
  readonly lease?: LeaseSnapshot
  readonly maxNodes?: number
}

export const DEFAULT_TREE_DEPTH = 4
export const MAX_TREE_DEPTH = 12
const DEFAULT_MAX_NODES = 512

const EDITOR_ACTIONS = [
  'draw',
  'fill_region',
  'set_selection',
  'move_selection',
  'manage_layers',
  'manage_palette',
  'replace_colors',
  'manage_semantic_nodes',
  'undo',
  'redo',
] as const

class Builder {
  readonly #all: PerceptionNode[] = []
  readonly #maxNodes: number
  truncated = false

  constructor(maxNodes: number) {
    this.#maxNodes = maxNodes
  }

  add(node: PerceptionNode): PerceptionNode {
    if (this.#all.length >= this.#maxNodes) {
      this.truncated = true
      return { ...node, children: undefined }
    }
    this.#all.push(node)
    return node
  }

  result(): { nodes: readonly PerceptionNode[]; truncated: boolean } {
    return { nodes: this.#all, truncated: this.truncated }
  }
}

function layerNode(layer: Layer, document: DocumentState, depth: number, maxDepth: number): PerceptionNode {
  const isActive = document.activeLayerId === layer.id
  const childObjects = document.nodes.filter((node) => node.layerIds.includes(layer.id))
  const children =
    depth < maxDepth && childObjects.length > 0
      ? childObjects.map((node) => objectNode(node, document))
      : undefined
  return {
    id: layer.id,
    kind: 'layer',
    name: layer.name,
    role: 'layer',
    bounds: { x: 0, y: 0, width: document.width, height: document.height },
    state: { visible: layer.visible, opacity: layer.opacity, active: isActive },
    children,
  }
}

function objectNode(node: SemanticNode, _document: DocumentState): PerceptionNode {
  return {
    id: node.id,
    kind: node.kind,
    name: node.name,
    role: node.kind === 'unnamed-raster' ? 'region' : 'object',
    bounds: node.bounds,
    state: {
      layerIds: [...node.layerIds],
      source: { actor: node.source.actor, operationId: node.source.operationId },
    },
  }
}

function selectionNode(selection: Selection): PerceptionNode {
  return {
    id: selection.id,
    kind: 'selection',
    name: selection.bounds === null ? 'no-selection' : 'selection',
    role: 'selection',
    ...(selection.bounds === null ? {} : { bounds: selection.bounds }),
    state: { active: selection.bounds !== null },
    actions: ['set_selection', 'move_selection'],
  }
}

/** 构建感知树。返回的节点数组是扁平的，父子关系通过 children 表达。 */
export function buildPerceptionTree(document: DocumentState, options: TreeOptions = {}): PerceptionTree {
  const depth = options.depth ?? DEFAULT_TREE_DEPTH
  if (!Number.isInteger(depth) || depth < 1 || depth > MAX_TREE_DEPTH) {
    throw new DomainError('LIMIT_EXCEEDED', `treeDepth 必须在 1—${MAX_TREE_DEPTH} 之间`, {
      max: MAX_TREE_DEPTH,
      requested: depth,
    })
  }
  const builder = new Builder(options.maxNodes ?? DEFAULT_MAX_NODES)
  // 深度不足 2 时子节点被省略，必须显式标记截断，客户端才知道"下面还有东西"。
  if (depth < 2) builder.truncated = true

  const sceneChildren: PerceptionNode[] = []
  if (depth >= 2) {
    for (const layer of document.layers) {
      sceneChildren.push(builder.add(layerNode(layer, document, 2, depth)))
    }
    for (const node of document.nodes) {
      if (node.layerIds.length === 0) sceneChildren.push(builder.add(objectNode(node, document)))
    }
  }

  const scene = builder.add({
    id: 'scene',
    kind: 'document',
    name: document.id,
    role: 'scene',
    bounds: { x: 0, y: 0, width: document.width, height: document.height },
    state: {
      width: document.width,
      height: document.height,
      revision: document.revision,
      layerCount: document.layers.length,
      activeLayerId: document.activeLayerId,
      nodeCount: document.nodes.length,
    },
    children: sceneChildren,
  })

  const sceneNodes = [scene, ...collect(sceneChildren)]

  if (options.includeEditor === false) {
    return { roots: ['scene'], nodes: sceneNodes, truncated: builder.truncated }
  }

  const editorChildren: PerceptionNode[] = []
  if (depth >= 2) {
    editorChildren.push(builder.add({ ...selectionNode(document.selection), children: undefined }))
    if (depth >= 3) {
      const active = activeLayer(document)
      const paletteChildren = document.palette.entries.map((entry) =>
        builder.add({
          id: entry.id,
          kind: 'palette-entry',
          name: entry.name,
          role: 'palette',
          state: {
            color: `#${(entry.color >>> 0).toString(16).padStart(8, '0')}`,
            active: document.palette.activeEntryId === entry.id,
          },
        }),
      )
      editorChildren.push(
        builder.add({
          id: 'palette',
          kind: 'palette',
          name: 'palette',
          role: 'palette',
          state: { entryCount: document.palette.entries.length },
          children: paletteChildren,
        }),
      )
      if (active !== undefined) {
        editorChildren.push(
          builder.add({
            id: 'active-layer',
            kind: 'active-layer',
            name: active.name,
            role: 'layer',
            state: { layerId: active.id },
          }),
        )
      }
    }
    editorChildren.push(
      builder.add({
        id: 'tools',
        kind: 'toolbox',
        name: 'tools',
        role: 'editor',
        state: { available: [...EDITOR_ACTIONS] },
        actions: [...EDITOR_ACTIONS],
      }),
    )
    if (options.lease !== undefined) {
      editorChildren.push(
        builder.add({
          id: 'lease',
          kind: 'edit-lease',
          name: 'edit-lease',
          role: 'lease',
          state: { ...options.lease },
          actions: ['acquire_edit_control', 'release_edit_control'],
        }),
      )
    }
  }

  const editor = builder.add({
    id: 'editor',
    kind: 'editor',
    name: 'editor',
    role: 'editor',
    state: {},
    children: editorChildren,
  })

  return {
    roots: ['editor', 'scene'],
    nodes: [editor, ...collect(editorChildren), ...sceneNodes],
    truncated: builder.truncated,
  }
}

/** 深度优先展开，保持构建顺序（行优先、图层从底到顶）。 */
function collect(nodes: readonly PerceptionNode[]): PerceptionNode[] {
  const out: PerceptionNode[] = []
  for (const node of nodes) {
    out.push(node)
    if (node.children && node.children.length > 0) out.push(...collect(node.children))
  }
  return out
}

export interface RegionDescription {
  readonly bounds: Bounds
  readonly pixels: number
  readonly nonEmptyPixels: number
  readonly nonEmptyBounds: Bounds | null
  readonly colors: readonly { color: string; count: number }[]
}

/** 无视觉输入时的结构化摘要：只给统计，不给"看起来像什么"的判断。 */
export function describeRegion(
  document: DocumentState,
  bounds: Bounds,
  limit = 8,
): RegionDescription {
  const active = activeLayer(document)
  if (active === undefined) {
    throw new DomainError('INVALID_ARGUMENT', '文档没有活动图层，无法统计区域')
  }
  return {
    bounds,
    ...colorStats(active.pixels, document.width, bounds, limit),
  }
}
