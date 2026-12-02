import {
  DEFAULT_EVENT_PAGE_SIZE,
  DEFAULT_TREE_DEPTH,
  MAX_BRUSH_SIZE,
  MAX_DOCUMENT_DIMENSION,
  MAX_EVENT_PAGE_SIZE,
  MAX_ID_LENGTH,
  MAX_INLINE_IMAGE_BYTES,
  MAX_LAYERS,
  MAX_NAME_LENGTH,
  MAX_PALETTE_ENTRIES,
  MAX_PLAN_STEPS,
  MAX_POINTS_PER_COMMAND,
  MAX_SCALES,
  MAX_TEXT_LENGTH,
  MAX_TREE_DEPTH,
  MAX_WAIT_MS,
  MIN_DOCUMENT_DIMENSION,
} from '@pas/domain'

/** 协议版本。工具 Schema、事件与资源 URI 的任何不兼容变更都必须递增主版本。 */
export const PROTOCOL_VERSION = '1.0.0'

/** 项目文件格式版本（manifest.json）。 */
export const PROJECT_FORMAT_VERSION = 1

/** 默认 MCP 端点与端口（开发文档 11）。 */
export const DEFAULT_MCP_PORT = 38127
export const DEFAULT_MCP_URL = `http://127.0.0.1:${DEFAULT_MCP_PORT}/mcp`

/**
 * 对外声明的限制表（get_capabilities 的返回值）。
 *
 * 这些数字**不在这里定义**：唯一事实源是 `@pas/domain` 的 limits。
 * 本表只是把领域常量命名成对外的字段名，避免两处各写一份 512/16/256。
 */
export const LIMITS = {
  minDocumentSize: MIN_DOCUMENT_DIMENSION,
  maxDocumentSize: MAX_DOCUMENT_DIMENSION,
  maxLayers: MAX_LAYERS,
  maxPaletteEntries: MAX_PALETTE_ENTRIES,
  maxBrushSize: MAX_BRUSH_SIZE,
  maxIdLength: MAX_ID_LENGTH,
  maxNameLength: MAX_NAME_LENGTH,
  maxTextLength: MAX_TEXT_LENGTH,
  maxPlanSteps: MAX_PLAN_STEPS,
  maxPointsPerCommand: MAX_POINTS_PER_COMMAND,
  maxScales: MAX_SCALES,
  maxTreeDepth: MAX_TREE_DEPTH,
  defaultTreeDepth: DEFAULT_TREE_DEPTH,
  maxEventPageSize: MAX_EVENT_PAGE_SIZE,
  defaultEventPageSize: DEFAULT_EVENT_PAGE_SIZE,
  maxInlineImageBytes: MAX_INLINE_IMAGE_BYTES,
  maxWaitMs: MAX_WAIT_MS,
} as const

export type Limits = typeof LIMITS
