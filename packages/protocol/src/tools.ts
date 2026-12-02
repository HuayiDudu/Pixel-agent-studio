import { z } from 'zod'
import { MAX_ID_LENGTH, MAX_NAME_LENGTH, MAX_TEXT_LENGTH } from '@pas/domain'
import {
  boundsSchema,
  colorSchema,
  commandResultSchema,
  documentIdSchema,
  machineErrorSchema,
  operationIdSchema,
  pointSchema,
  revisionSchema,
} from './schemas.ts'
import { PROTOCOL_VERSION } from './version.ts'

export type ToolKind = 'read' | 'write' | 'session'

/**
 * 分层约定（见 specs/responsibility-and-errors.md）：
 * 协议 Schema 只校验"结构"，即类型、枚举、必填、整数性、字符串长度这类格式约束；
 * 一切"容量"判断（尺寸、图层数、笔尖大小、批量条数、等待时长）都由领域层/应用层执行，
 * 以便返回语义正确的错误码（LIMIT_EXCEEDED），而不是把业务规则塞进 Schema。
 */
export interface ToolDefinition {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly kind: ToolKind
  readonly input: z.ZodTypeAny
  readonly output: z.ZodTypeAny
}

/** 写工具必须携带的公共信封（扁平化到 MCP arguments 顶层）。 */
const envelope = {
  documentId: documentIdSchema,
  operationId: operationIdSchema,
  baseRevision: revisionSchema.describe('写入必须与当前文档版本一致，过期返回 REVISION_CONFLICT'),
}

const drawToolSchema = z.enum(['brush', 'eraser', 'line', 'rect', 'ellipse'])

const observationSchema = z.object({
  documentId: documentIdSchema,
  revision: revisionSchema,
  visual: z.object({
    mode: z.enum(['image+structure', 'structured-fallback']),
    supported: z.boolean(),
    reason: z.string().optional(),
  }),
  tree: z.object({
    roots: z.array(z.enum(['editor', 'scene'])),
    truncated: z.boolean(),
    nodes: z.array(z.record(z.unknown())).optional(),
  }),
  views: z
    .array(
      z.object({
        scale: z.number().int(),
        bounds: boundsSchema,
        bytes: z.number().int().optional(),
        resourceUri: z.string().optional(),
        inlineOmitted: z.string().optional(),
      }),
    )
    .optional(),
  document: z.record(z.unknown()).optional(),
  diagnostics: z.array(machineErrorSchema),
})

const eventSchema = z.object({
  seq: z.number().int().min(0),
  revision: revisionSchema,
  type: z.enum([
    'document.changed',
    'selection.changed',
    'lease.changed',
    'plan.changed',
    'task.updated',
    'projection.failed',
    'persistence.changed',
  ]),
  operationId: operationIdSchema.optional(),
  actor: z.enum(['user', 'agent', 'system']).optional(),
  changedBounds: z.array(boundsSchema).optional(),
  summary: z.string().optional(),
})

const leaseStateSchema = z.object({
  holder: z.enum(['user', 'agent', 'none']),
  generation: z.number().int().min(0),
  state: z.enum(['idle', 'writing', 'handoff', 'closed']),
  requestId: z.string().optional(),
})

const planStepSchema = z.object({
  id: z.string().min(1).max(MAX_ID_LENGTH),
  title: z.string().min(1).max(MAX_TEXT_LENGTH),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'interrupted']).optional(),
})

/**
 * 撤销/重做目标。协议层用领域语言（operationId / stepId）表达，
 * 内核层的 (kind, id) 组合由应用层翻译，不出现在 wire format 里。
 * 二者互斥：同时给或都不给都是 INVALID_ARGUMENT。
 */
const undoTargetSchema = z
  .union([
    z.object({ operationId: operationIdSchema }).strict(),
    z.object({ stepId: z.string().min(1).max(MAX_ID_LENGTH) }).strict(),
  ])
  .describe('二选一：{"operationId": "..."} 或 {"stepId": "..."}')

export const RAW_TOOLS: readonly ToolDefinition[] = [
  {
    name: 'get_capabilities',
    title: '读取能力',
    description:
      '返回协议版本、容量限制、视觉能力模式与宿主适配信息。Agent 开始任何绘制前应先调用，以判断是否能消费图片。',
    kind: 'read',
    input: z.object({}),
    output: z.object({
      protocolVersion: z.literal(PROTOCOL_VERSION),
      limits: z.record(z.number()),
      visual: z.object({
        mode: z.enum(['image+structure', 'structured-fallback']),
        supported: z.boolean(),
        reason: z.string().optional(),
      }),
      host: z
        .object({
          name: z.string().optional(),
          version: z.string().optional(),
          attachmentsEnabled: z.boolean().optional(),
        })
        .optional(),
    }),
  },
  {
    name: 'create_document',
    title: '创建文档',
    description:
      '创建静态像素画文档。尺寸为 1—512 的整数；默认生成一个透明图层与 16 色默认调色板。operationId 用于幂等。',
    kind: 'write',
    input: z.object({
      operationId: operationIdSchema,
      width: z.number().int().describe('画布宽（像素）；1—512 由领域层校验，超限返回 LIMIT_EXCEEDED'),
      height: z.number().int().describe('画布高（像素）；1—512 由领域层校验，超限返回 LIMIT_EXCEEDED'),
      background: colorSchema.optional(),
      palette: z.array(colorSchema).optional().describe('自定义调色板；条目上限由领域层校验'),
      layerName: z.string().min(1).max(MAX_NAME_LENGTH).optional().describe('初始图层名，默认 "Layer 0"'),
      projectId: z.string().min(1).max(MAX_ID_LENGTH).optional(),
    }),
    output: z.object({
      documentId: documentIdSchema,
      revision: revisionSchema,
      width: z.number().int(),
      height: z.number().int(),
    }),
  },
  {
    name: 'open_document',
    title: '打开项目',
    description: '打开受管工作区里的项目，返回文档 ID、当前版本与 projectId。关闭 UI 不等于关闭文档。',
    kind: 'session',
    input: z.object({ projectId: z.string().min(1).max(MAX_ID_LENGTH) }),
    output: z.object({
      documentId: documentIdSchema,
      revision: revisionSchema,
      projectId: z.string().min(1).max(MAX_ID_LENGTH).optional(),
    }),
  },
  {
    name: 'save_document',
    title: '保存文档',
    description: '把当前快照与日志写入受管工作区，返回已持久化的版本。',
    kind: 'write',
    input: z.object({
      documentId: documentIdSchema,
      operationId: operationIdSchema,
      baseRevision: revisionSchema.optional(),
    }),
    output: z.object({
      documentId: documentIdSchema,
      persistedRevision: revisionSchema,
      savedAt: z.string().optional(),
    }),
  },
  {
    name: 'close_document',
    title: '关闭文档',
    description: '关闭文档会话并释放资源；核心服务继续运行。关闭前强制执行一次保存。',
    kind: 'session',
    input: z.object({ documentId: documentIdSchema, operationId: operationIdSchema.optional() }),
    output: z.object({ documentId: documentIdSchema, closed: z.boolean() }),
  },
  {
    name: 'get_observation',
    title: '观察文档',
    description:
      '返回同一 revision 下的结构投影（感知树、文档状态）、图像投影（最近邻 PNG 或资源链接）与诊断。scales 默认 [1, "fit"]，最多 3 个尺度。',
    kind: 'read',
    input: z.object({
      documentId: documentIdSchema,
      revision: revisionSchema.optional(),
      scales: z
        .array(z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8), z.literal('fit')]))
        .optional()
        .describe('最多 3 个尺度由应用层校验，超限返回 LIMIT_EXCEEDED'),
      region: boundsSchema.optional(),
      layerIds: z.array(z.string().min(1)).optional(),
      treeDepth: z.number().int().min(1).optional().describe('1—12，上限由应用层校验'),
      inlineImages: z.boolean().optional(),
      includeEditorTree: z.boolean().optional(),
    }),
    output: observationSchema,
  },
  {
    name: 'get_events',
    title: '增量读取事件',
    description:
      '按事件游标读取用户与 Agent 的操作摘要。返回 nextSeq 与 hasMore；游标失效返回 EVENT_GAP，此时应全量重新观察。',
    kind: 'read',
    input: z.object({
      documentId: documentIdSchema,
      afterSeq: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).optional().describe('1—200，上限由应用层校验'),
    }),
    output: z.object({
      events: z.array(eventSchema),
      nextSeq: z.number().int().min(0),
      hasMore: z.boolean(),
    }),
  },
  {
    name: 'acquire_edit_control',
    title: '获取编辑权',
    description:
      '获取 Agent 写入权。空闲时立即成功；用户正在写入时返回 LEASE_HELD 或进入有超时的交接队列。读取不需要编辑权。',
    kind: 'write',
    input: z.object({
      ...envelope,
      waitMs: z.number().int().min(0).optional().describe('0—30000 毫秒；上限由应用层校验'),
    }),
    output: z.object({ lease: leaseStateSchema, granted: z.boolean() }),
  },
  {
    name: 'release_edit_control',
    title: '交出编辑权',
    description: '把写入权交还用户（或交回空闲），generation 递增。',
    kind: 'write',
    input: z.object({ ...envelope }),
    output: z.object({ lease: leaseStateSchema }),
  },
  {
    name: 'update_plan',
    title: '更新计划',
    description:
      '创建或更新 Agent 计划与步骤状态。计划不是写入像素的前提；步骤只有在全部必要命令提交后才能标记 completed。',
    kind: 'write',
    input: z.object({
      ...envelope,
      planId: z.string().min(1).max(MAX_ID_LENGTH),
      goal: z.string().min(1).max(MAX_TEXT_LENGTH),
      steps: z.array(planStepSchema).min(1).describe('步骤上限 32 由应用层校验'),
      currentStepId: z.string().nullable().optional(),
    }),
    output: commandResultSchema,
  },
  {
    name: 'cancel_task',
    title: '中止任务',
    description:
      '中止 Agent 后续命令。after-current 让当前原子命令正常提交；rollback-current 只在命令本身支持回滚时可用。',
    kind: 'write',
    input: z.object({
      ...envelope,
      taskId: z.string().min(1).max(MAX_ID_LENGTH),
      mode: z.enum(['after-current', 'rollback-current']),
    }),
    output: commandResultSchema,
  },
  {
    name: 'draw',
    title: '绘制',
    description:
      '画笔 / 橡皮 / 直线 / 矩形 / 椭圆。所有坐标是文档内整数；越界部分按画布与选区裁剪。一次调用是一个原子命令。',
    kind: 'write',
    input: z.object({
      ...envelope,
      tool: drawToolSchema,
      points: z.array(pointSchema).min(1).describe('上限 4096 由应用层校验'),
      color: colorSchema.optional().describe('brush/line/rect/ellipse 必填；eraser 忽略'),
      size: z.number().int().min(1).optional().describe('笔尖边长 1—16；上限由应用层校验'),
      layerId: z.string().min(1).optional(),
      mode: z.enum(['fill', 'stroke']).optional().describe('只对 rect/ellipse 生效，默认 stroke'),
    }),
    output: commandResultSchema,
  },
  {
    name: 'fill_region',
    title: '区域填充',
    description: '从起点做 4 连通连续填充，颜色容差固定为 0，遵守活动选区。',
    kind: 'write',
    input: z.object({
      ...envelope,
      x: z.number().int(),
      y: z.number().int(),
      color: colorSchema,
      layerId: z.string().min(1).optional(),
    }),
    output: commandResultSchema,
  },
  {
    name: 'set_selection',
    title: '设置选区',
    description: '设置矩形选区或清除选区。选区变化本身产生事件与版本。',
    kind: 'write',
    input: z.object({ ...envelope, bounds: boundsSchema.nullable() }),
    output: commandResultSchema,
  },
  {
    name: 'move_selection',
    title: '移动选区内容',
    description: '把选区像素按整数偏移移动，源区域清空。整体作为一个命令，可撤销。',
    kind: 'write',
    input: z.object({
      ...envelope,
      dx: z.number().int(),
      dy: z.number().int(),
      layerId: z.string().min(1).optional(),
    }),
    output: commandResultSchema.extend({ selectionBounds: boundsSchema.nullable().optional() }),
  },
  {
    name: 'manage_layers',
    title: '管理图层',
    description: '新增、删除、重命名、排序、显示隐藏、透明度与活动图层。图层数组从底到顶，最多 16 层。',
    kind: 'write',
    input: z.object({
      ...envelope,
      action: z.enum(['add', 'remove', 'rename', 'reorder', 'set-visible', 'set-opacity', 'set-active']),
      layerId: z.string().min(1).optional(),
      name: z.string().min(1).max(MAX_NAME_LENGTH).optional(),
      visible: z.boolean().optional(),
      opacity: z.number().int().min(0).max(255).optional(),
      afterLayerId: z.string().min(1).nullable().optional(),
    }),
    output: commandResultSchema,
  },
  {
    name: 'manage_palette',
    title: '管理调色板',
    description: '新增、删除、修改条目，或选择活动颜色。修改条目不隐式重写既有像素。',
    kind: 'write',
    input: z.object({
      ...envelope,
      action: z.enum(['add', 'remove', 'update', 'select']),
      entryId: z.string().min(1).optional(),
      color: colorSchema.optional(),
      index: z.number().int().min(0).optional(),
      name: z.string().min(1).max(MAX_NAME_LENGTH).optional().describe('条目别名（add/update）'),
    }),
    output: commandResultSchema,
  },
  {
    name: 'replace_colors',
    title: '批量替换颜色',
    description: '显式把 from 颜色替换为 to 颜色，可按图层与选区限制。调色板修改不会触发替换。',
    kind: 'write',
    input: z.object({
      ...envelope,
      from: colorSchema,
      to: colorSchema,
      layerIds: z.array(z.string().min(1)).optional(),
      selectionOnly: z.boolean().optional(),
    }),
    output: commandResultSchema,
  },
  {
    name: 'manage_semantic_nodes',
    title: '管理语义节点',
    description:
      '为已知对象或区域命名并关联图层与边界。只允许 Agent 创建、用户命名或显式导入元数据；不得从像素推断物体名称。',
    kind: 'write',
    input: z.object({
      ...envelope,
      action: z.enum(['create', 'rename', 'delete']),
      nodeId: z.string().min(1).optional(),
      name: z.string().min(1).max(MAX_NAME_LENGTH).optional(),
      kind: z.enum(['named-object', 'pixel-region', 'unnamed-raster']).optional(),
      bounds: boundsSchema.optional(),
      layerIds: z.array(z.string().min(1)).optional(),
    }),
    output: commandResultSchema,
  },
  {
    name: 'undo',
    title: '撤销',
    description: '撤销单个命令或一个计划步骤，产生新版本。历史只追加，不物理删除。',
    kind: 'write',
    input: z.object({
      ...envelope,
      target: undoTargetSchema,
    }),
    output: commandResultSchema.extend({
      completedUndoOperations: z.array(operationIdSchema).optional(),
      remainingUndoOperations: z.array(z.string()).optional(),
    }),
  },
  {
    name: 'redo',
    title: '重做',
    description: '重做被撤销的命令或步骤，产生新版本。',
    kind: 'write',
    input: z.object({
      ...envelope,
      target: undoTargetSchema,
    }),
    output: commandResultSchema,
  },
  {
    name: 'import_png',
    title: '导入 PNG',
    description:
      '把受管资源导入为新图层或新文档。导入像素只作为像素和区域存在，不会被自动识别成物体。',
    kind: 'write',
    input: z.object({
      ...envelope,
      resourceUri: z.string().min(1).max(MAX_TEXT_LENGTH),
      asNewLayer: z.boolean(),
    }),
    output: commandResultSchema.extend({ layerId: z.string().optional() }),
  },
  {
    name: 'export_png',
    title: '导出 PNG',
    description: '导出当前合成图，返回资源引用；组合根配置了落盘钩子时同时返回服务器上的文件路径。导出成功不代表项目已保存。',
    kind: 'read',
    input: z.object({
      documentId: documentIdSchema,
      revision: revisionSchema.optional(),
    }),
    output: z.object({
      documentId: documentIdSchema,
      revision: revisionSchema,
      resourceUri: z.string(),
      bytes: z.number().int().min(0),
      file: z.string().optional().describe('落盘后的绝对路径；未配置落盘钩子时省略'),
    }),
  },
]

/**
 * 工具列表。所有顶层 input 都强制 `.strict()`：
 * 多余的参数必须报错，而不是被 zod 静默剥掉——
 * "接受参数却不生效" 与本项目"不伪造成功"的原则冲突。
 */
export const TOOLS: readonly ToolDefinition[] = RAW_TOOLS.map((tool) => ({
  ...tool,
  input: asStrict(tool.input),
}))

function asStrict(schema: z.ZodTypeAny): z.ZodTypeAny {
  return schema instanceof z.ZodObject ? schema.strict() : schema
}

export const TOOL_NAMES: readonly string[] = TOOLS.map((tool) => tool.name)

export function getTool(name: string): ToolDefinition | undefined {
  return TOOLS.find((tool) => tool.name === name)
}

export function writeTools(): readonly ToolDefinition[] {
  return TOOLS.filter((tool) => tool.kind === 'write')
}

export function assertUniqueToolNames(): void {
  const seen = new Set<string>()
  for (const tool of TOOLS) {
    if (seen.has(tool.name)) throw new Error(`工具名重复：${tool.name}`)
    seen.add(tool.name)
  }
}
